import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  OriaCoreProjectRef,
  OriaCoreResolvedProject,
  OriaCoreRuntimeService,
} from '../oria-engine/service-types';
import type {
  WorktreeCreationReceipt,
  WorktreeRemovalReceipt,
  WorktreeTaskCoordinatorJournal,
  WorktreeTaskCoordinatorJournalStore,
} from './task-coordinator';
import type { WorktreeTaskGate } from './task-gate';
import type {
  CreateManagedWorktreeRequest,
  OriaCoreManagedWorktreeOwner,
  OriaCoreManagedWorktreeProjectIdentity,
  ManagedWorktreeBinding,
} from './types';
import { getDefaultManagedWorktreeBranchPrefix } from './default';

const execFileAsync = promisify(execFile);

export async function runWorktreeGit(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    timeout: 30_000,
    windowsHide: true,
    env,
  }).catch((error) => {
    throw new Error((error.stderr || message(error)).trim());
  });
}

export interface OriaCoreWorktreeLifecycle {
  create(request: CreateManagedWorktreeRequest): Promise<ManagedWorktreeBinding>;
  bindOwner(
    bindingId: string,
    owner: OriaCoreManagedWorktreeOwner,
    project: OriaCoreManagedWorktreeProjectIdentity
  ): Promise<void>;
  list(): Promise<ManagedWorktreeBinding[]>;
  reconcile(): Promise<ManagedWorktreeBinding[]>;
  remove(bindingId: string): Promise<void>;
  rollbackCreation(bindingId: string): Promise<{ worktreeRemoved: true; branchRemoved: boolean }>;
  finalizeMissingRemoval(bindingId: string, expectedWorktreeRoot: string): Promise<void>;
}

export type OriaCoreWorktreeSessionPort = Pick<
  OriaCoreRuntimeService,
  | 'resolveProject'
  | 'createManagedSession'
  | 'deleteDurableSession'
  | 'resolveManagedSessionOwner'
  | 'durableSessionExists'
  | 'hasActiveSessionTree'
>;

export interface OriaCoreWorktreeTaskCoordinatorOptions {
  oriaCore: OriaCoreWorktreeSessionPort;
  worktrees: OriaCoreWorktreeLifecycle;
  journal: WorktreeTaskCoordinatorJournalStore;
  gate: WorktreeTaskGate;
  terminalUsage: { hasActiveTerminal(worktreeRoot: string): Promise<boolean> };
  pathExists(candidate: string): Promise<boolean>;
  createId(): string;
  createBranchSuffix(): string;
  getGitBranchPrefix?: () => unknown;
  now?: () => string;
}

export type OriaCoreWorktreeTaskFailure =
  | 'project-missing'
  | 'create-failed'
  | 'cleanup-failed'
  | 'owner-mismatch'
  | 'binding-missing'
  | 'binding-not-ready'
  | 'task-active'
  | 'remove-failed'
  | 'partial-cleanup'
  | 'cleanup-receipt-missing'
  | 'stale-receipt';

export interface OriaCoreWorktreeTaskResult {
  ok: boolean;
  reason?: OriaCoreWorktreeTaskFailure;
  error?: string;
  publicSessionId?: string;
  owner?: OriaCoreManagedWorktreeOwner;
  binding?: ManagedWorktreeBinding;
  bindings?: Array<
    ManagedWorktreeBinding & {
      recovery?: 'unowned' | 'session-missing' | 'creation-mismatch';
    }
  >;
  worktreeRemoved?: boolean;
}

export interface OriaCoreWorktreeDeleteRequest {
  ownerId: number;
  sessionId: string;
  bindingId: string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function taskBranchPrefix(value: unknown): string {
  if (typeof value !== 'string') return 'oria/task-';
  const prefix = value
    .trim()
    .slice(0, 64)
    .split('/')
    .map((component) =>
      component
        .replace(/[^a-zA-Z0-9_.-]/g, '-')
        .replace(/\.{2,}/g, '-')
        .replace(/^\.+|\.+$/g, '')
        .replace(/(?:\.lock)+$/i, '')
    )
    .filter(Boolean)
    .join('/')
    .replace(/^[-/]+/, '');
  return prefix && /[a-zA-Z0-9_]/.test(prefix) ? `${prefix}/task-` : 'oria/task-';
}

function sameOwner(
  left: OriaCoreManagedWorktreeOwner | undefined,
  right: OriaCoreManagedWorktreeOwner
): boolean {
  return left?.profile === right.profile && left?.storedSessionId === right.storedSessionId;
}

export class OriaCoreWorktreeTaskCoordinator {
  private readonly options: OriaCoreWorktreeTaskCoordinatorOptions;
  private readonly now: () => string;
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(options: OriaCoreWorktreeTaskCoordinatorOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  createTask(request: {
    ownerId: number;
    project: OriaCoreProjectRef;
    skillCreationMode?: 'auto' | 'curated';
  }): Promise<OriaCoreWorktreeTaskResult> {
    return this.runExclusive(() => this.createTaskExclusive(request));
  }

  private async createTaskExclusive(request: {
    ownerId: number;
    project: OriaCoreProjectRef;
    skillCreationMode?: 'auto' | 'curated';
  }): Promise<OriaCoreWorktreeTaskResult> {
    let resolved: OriaCoreResolvedProject;
    try {
      resolved = await this.options.oriaCore.resolveProject(request.ownerId, request.project);
    } catch (error) {
      return { ok: false, reason: 'project-missing', error: message(error) };
    }
    if (
      resolved.projectId !== request.project.id ||
      resolved.profile !== request.project.profile ||
      resolved.isAuto !== request.project.isAuto
    ) {
      return { ok: false, reason: 'project-missing' };
    }

    let binding: ManagedWorktreeBinding;
    try {
      const suffix = this.options.createBranchSuffix();
      if (!/^[a-z0-9]{8}$/.test(suffix)) throw new Error('Invalid generated branch suffix.');
      // For a detached checkout Git returns HEAD. Other lookup failures must fail creation.
      const baseRef = (
        await runWorktreeGit(resolved.root, ['rev-parse', '--abbrev-ref', 'HEAD'])
      ).stdout.trim();
      binding = await this.options.worktrees.create({
        repoRoot: resolved.root,
        baseRef,
        branchName: `${taskBranchPrefix(
          (this.options.getGitBranchPrefix ?? getDefaultManagedWorktreeBranchPrefix)()
        )}${suffix}`,
      });
    } catch (error) {
      return { ok: false, reason: 'create-failed', error: message(error) };
    }

    const creation: WorktreeCreationReceipt = {
      id: this.options.createId(),
      bindingId: binding.id,
      projectId: resolved.projectId,
      worktreeRoot: binding.worktreeRoot,
      createdAt: this.now(),
    };
    let journal: WorktreeTaskCoordinatorJournal;
    try {
      journal = await this.options.journal.load();
      await this.options.journal.save({
        ...journal,
        creations: [...journal.creations, creation],
      });
    } catch (error) {
      return this.rollbackUnownedCreation(binding, error);
    }

    let publicSessionId: string;
    let owner: OriaCoreManagedWorktreeOwner;
    try {
      const created = await this.options.oriaCore.createManagedSession(request.ownerId, {
        workbenchStyle: true,
        ...(request.skillCreationMode === 'curated'
          ? { skillCreationMode: 'curated' as const }
          : {}),
        cwd: binding.worktreeRoot,
        gitCommonDir: binding.gitCommonDir,
        projectId: resolved.projectId,
        ...(resolved.profile ? { profile: resolved.profile } : {}),
      });
      publicSessionId = created.publicSessionId;
      owner = { profile: resolved.profile, storedSessionId: created.storedSessionId };
    } catch (error) {
      return this.rollbackUnownedCreation(binding, error, journal, creation);
    }
    try {
      const withOwner = {
        ...journal,
        creations: [...journal.creations, { ...creation, owner }],
      };
      await this.options.journal.save(withOwner);
      journal = withOwner;
    } catch (error) {
      const cleanupErrors: string[] = [];
      try {
        await this.options.oriaCore.deleteDurableSession(request.ownerId, owner);
      } catch (cleanupError) {
        cleanupErrors.push(message(cleanupError));
      }
      try {
        await this.options.worktrees.rollbackCreation(binding.id);
      } catch (cleanupError) {
        cleanupErrors.push(message(cleanupError));
      }
      if (cleanupErrors.length === 0) {
        await this.options.journal.save({
          ...journal,
          creations: journal.creations.filter((item) => item.id !== creation.id),
        });
        return {
          ok: false,
          reason: 'create-failed',
          error: message(error),
          owner,
          worktreeRemoved: true,
        };
      }
      const failedCreation = { ...creation, owner, cleanupFailed: true };
      await this.options.journal.save({
        ...journal,
        creations: [...journal.creations.filter((item) => item.id !== creation.id), failedCreation],
      });
      return {
        ok: false,
        reason: 'cleanup-failed',
        owner,
        error: [message(error), ...cleanupErrors].join('; '),
      };
    }

    try {
      const projectIdentity = { profile: resolved.profile, projectId: resolved.projectId };
      await this.options.worktrees.bindOwner(binding.id, owner, projectIdentity);
      await this.options.journal.save({
        ...journal,
        creations: journal.creations.filter((item) => item.id !== creation.id),
      });
      return {
        ok: true,
        publicSessionId,
        owner,
        binding: { ...binding, owner, project: projectIdentity },
      };
    } catch (error) {
      const cleanupErrors: string[] = [];
      try {
        await this.options.oriaCore.deleteDurableSession(request.ownerId, owner);
      } catch (cleanupError) {
        cleanupErrors.push(message(cleanupError));
      }
      try {
        await this.options.worktrees.rollbackCreation(binding.id);
      } catch (cleanupError) {
        cleanupErrors.push(message(cleanupError));
      }
      if (cleanupErrors.length === 0) {
        await this.options.journal.save({
          ...journal,
          creations: journal.creations.filter((item) => item.id !== creation.id),
        });
        return {
          ok: false,
          reason: 'create-failed',
          error: message(error),
          owner,
          worktreeRemoved: true,
        };
      }
      const failedCreation = { ...creation, owner, cleanupFailed: true };
      await this.options.journal.save({
        ...journal,
        creations: [...journal.creations.filter((item) => item.id !== creation.id), failedCreation],
      });
      return {
        ok: false,
        reason: 'cleanup-failed',
        owner,
        error: [message(error), ...cleanupErrors].join('; '),
      };
    }
  }

  private async rollbackUnownedCreation(
    binding: ManagedWorktreeBinding,
    error: unknown,
    journal?: WorktreeTaskCoordinatorJournal,
    creation?: WorktreeCreationReceipt
  ): Promise<OriaCoreWorktreeTaskResult> {
    try {
      await this.options.worktrees.rollbackCreation(binding.id);
      if (journal && creation) {
        await this.options.journal.save({
          ...journal,
          creations: journal.creations.filter((item) => item.id !== creation.id),
        });
      }
      return {
        ok: false,
        reason: 'create-failed',
        error: message(error),
        worktreeRemoved: true,
      };
    } catch (cleanupError) {
      if (journal && creation) {
        await this.options.journal.save({
          ...journal,
          creations: [
            ...journal.creations.filter((item) => item.id !== creation.id),
            { ...creation, cleanupFailed: true },
          ],
        });
      }
      return {
        ok: false,
        reason: 'cleanup-failed',
        error: `${message(error)}; ${message(cleanupError)}`,
      };
    }
  }

  reconcile(ownerId?: number): Promise<OriaCoreWorktreeTaskResult> {
    return this.runExclusive(async () => {
      let [bindings, journal] = await Promise.all([
        this.options.worktrees.reconcile(),
        this.options.journal.load(),
      ]);
      let removalRecoveryFailed = false;
      if (ownerId !== undefined) {
        for (const receipt of [...journal.removals]) {
          if (!receipt.owner) {
            removalRecoveryFailed = true;
            continue;
          }
          try {
            if (receipt.stage === 'remove-authorized') {
              const pendingBinding = bindings.find((binding) => binding.id === receipt.bindingId);
              if (
                (pendingBinding &&
                  (!sameOwner(pendingBinding.owner, receipt.owner) ||
                    pendingBinding.worktreeRoot !== receipt.worktreeRoot ||
                    pendingBinding.state !== 'missing')) ||
                (await this.options.pathExists(receipt.worktreeRoot))
              ) {
                continue;
              }
              await this.options.worktrees.finalizeMissingRemoval(
                receipt.bindingId,
                receipt.worktreeRoot
              );
              journal = this.withRemovalStage(journal, receipt.bindingId, 'worktree-removed');
              await this.options.journal.save(journal);
              bindings = bindings.filter((binding) => binding.id !== receipt.bindingId);
            }
            const current = journal.removals.find((item) => item.bindingId === receipt.bindingId);
            if (current?.stage === 'worktree-removed') {
              journal = await this.deleteDurableOwnerAndClearReceipt(
                ownerId,
                current.owner!,
                current.bindingId,
                journal
              );
            }
          } catch {
            removalRecoveryFailed = true;
          }
        }
      }
      const bindingById = new Map(bindings.map((binding) => [binding.id, binding]));
      const remainingCreations: WorktreeCreationReceipt[] = [];
      const creationMismatchBindingIds = new Set<string>();
      const unownedCreationBindingIds = new Set<string>();
      let creationRecoveryFailed = false;
      for (const creation of journal.creations) {
        const pendingBinding = bindingById.get(creation.bindingId);
        if (
          pendingBinding &&
          creation.owner &&
          sameOwner(pendingBinding.owner, creation.owner) &&
          pendingBinding.worktreeRoot === creation.worktreeRoot &&
          pendingBinding.project?.profile === creation.owner.profile &&
          pendingBinding.project?.projectId === creation.projectId
        ) {
          try {
            if (await this.options.oriaCore.durableSessionExists(creation.owner)) continue;
          } catch {
            // Lookup uncertainty must preserve the recovery receipt.
          }
        }
        creationRecoveryFailed = true;
        if (pendingBinding) {
          if (!creation.owner && !pendingBinding.owner) {
            unownedCreationBindingIds.add(pendingBinding.id);
          } else {
            creationMismatchBindingIds.add(pendingBinding.id);
          }
        }
        remainingCreations.push(creation);
      }
      if (remainingCreations.length !== journal.creations.length) {
        await this.options.journal.save({ ...journal, creations: remainingCreations });
      }
      const snapshots = await Promise.all(
        bindings.map(async (binding) => {
          if (unownedCreationBindingIds.has(binding.id)) {
            return {
              ...binding,
              state: 'orphaned' as const,
              recovery: 'unowned' as const,
            };
          }
          if (creationMismatchBindingIds.has(binding.id)) {
            return {
              ...binding,
              state: 'orphaned' as const,
              recovery: 'creation-mismatch' as const,
            };
          }
          const removal = journal.removals.find((item) => item.bindingId === binding.id);
          if (removal && removal.stage !== 'worktree-removed') {
            return { ...binding, state: 'removing' as const };
          }
          if (!binding.owner) {
            return { ...binding, state: 'orphaned' as const, recovery: 'unowned' as const };
          }
          try {
            if (!(await this.options.oriaCore.durableSessionExists(binding.owner))) {
              return {
                ...binding,
                state: 'orphaned' as const,
                recovery: 'session-missing' as const,
              };
            }
          } catch {
            return {
              ...binding,
              state: 'orphaned' as const,
              recovery: 'session-missing' as const,
            };
          }
          return binding;
        })
      );
      return {
        ok: !creationRecoveryFailed && !removalRecoveryFailed,
        ...(creationRecoveryFailed || removalRecoveryFailed
          ? { reason: 'cleanup-failed' as const }
          : {}),
        bindings: snapshots,
      };
    });
  }

  deleteTask(request: OriaCoreWorktreeDeleteRequest): Promise<OriaCoreWorktreeTaskResult> {
    return this.runExclusive(async () => {
      let owner: OriaCoreManagedWorktreeOwner;
      try {
        owner = await this.options.oriaCore.resolveManagedSessionOwner(
          request.ownerId,
          request.sessionId
        );
      } catch (error) {
        return { ok: false, reason: 'owner-mismatch', error: message(error) };
      }
      const journal = await this.options.journal.load();
      const existing = journal.removals.find(
        (item) => item.bindingId === request.bindingId || item.sessionId === request.sessionId
      );
      if (existing) return this.retryCleanupExclusive(request, owner, journal, existing);

      const binding = (await this.options.worktrees.reconcile()).find(
        (item) => item.id === request.bindingId
      );
      if (!binding) return { ok: false, reason: 'binding-missing' };
      if (!sameOwner(binding.owner, owner)) return { ok: false, reason: 'owner-mismatch' };
      if (binding.state !== 'ready') {
        return { ok: false, reason: 'binding-not-ready', error: binding.state };
      }
      return this.removeAuthorizedTask(request, owner, journal, binding);
    });
  }

  retryCleanup(request: OriaCoreWorktreeDeleteRequest): Promise<OriaCoreWorktreeTaskResult> {
    return this.runExclusive(async () => {
      let owner: OriaCoreManagedWorktreeOwner;
      try {
        owner = await this.options.oriaCore.resolveManagedSessionOwner(
          request.ownerId,
          request.sessionId
        );
      } catch (error) {
        return { ok: false, reason: 'owner-mismatch', error: message(error) };
      }
      const journal = await this.options.journal.load();
      const receipt = journal.removals.find((item) => item.bindingId === request.bindingId);
      if (!receipt) return { ok: false, reason: 'cleanup-receipt-missing' };
      return this.retryCleanupExclusive(request, owner, journal, receipt);
    });
  }

  private async retryCleanupExclusive(
    request: OriaCoreWorktreeDeleteRequest,
    owner: OriaCoreManagedWorktreeOwner,
    journal: WorktreeTaskCoordinatorJournal,
    receipt: WorktreeRemovalReceipt
  ): Promise<OriaCoreWorktreeTaskResult> {
    if (
      receipt.sessionId !== request.sessionId ||
      receipt.bindingId !== request.bindingId ||
      !sameOwner(receipt.owner, owner)
    ) {
      return { ok: false, reason: 'stale-receipt' };
    }
    if (receipt.stage === 'worktree-removed') {
      return this.deleteSessionAndClear(request, owner, journal);
    }
    const binding = (await this.options.worktrees.reconcile()).find(
      (item) => item.id === request.bindingId
    );
    if (!binding) {
      if (receipt.stage !== 'remove-authorized') {
        return { ok: false, reason: 'stale-receipt' };
      }
      if (await this.options.pathExists(receipt.worktreeRoot)) {
        return { ok: false, reason: 'stale-receipt' };
      }
      await this.options.worktrees.finalizeMissingRemoval(receipt.bindingId, receipt.worktreeRoot);
      const removedJournal = this.withRemovalStage(journal, receipt.bindingId, 'worktree-removed');
      await this.options.journal.save(removedJournal);
      return this.deleteSessionAndClear(request, owner, removedJournal);
    }
    if (!sameOwner(binding.owner, owner)) {
      return { ok: false, reason: 'owner-mismatch' };
    }
    if (
      receipt.stage === 'remove-authorized' &&
      binding.state === 'missing' &&
      !(await this.options.pathExists(receipt.worktreeRoot))
    ) {
      await this.options.worktrees.finalizeMissingRemoval(receipt.bindingId, receipt.worktreeRoot);
      const removedJournal = this.withRemovalStage(journal, receipt.bindingId, 'worktree-removed');
      await this.options.journal.save(removedJournal);
      return this.deleteSessionAndClear(request, owner, removedJournal);
    }
    if (binding.state !== 'ready' && binding.state !== 'removing') {
      return { ok: false, reason: 'binding-not-ready', error: binding.state };
    }
    return this.removeAuthorizedTask(request, owner, journal, binding, receipt);
  }

  private async removeAuthorizedTask(
    request: OriaCoreWorktreeDeleteRequest,
    owner: OriaCoreManagedWorktreeOwner,
    journal: WorktreeTaskCoordinatorJournal,
    binding: ManagedWorktreeBinding,
    existing?: WorktreeRemovalReceipt
  ): Promise<OriaCoreWorktreeTaskResult> {
    const lease = this.options.gate.beginRemoval(binding.id);
    const now = this.now();
    const receipt: WorktreeRemovalReceipt = existing ?? {
      sessionId: request.sessionId,
      bindingId: binding.id,
      worktreeRoot: binding.worktreeRoot,
      owner,
      stage: 'fenced',
      createdAt: now,
      updatedAt: now,
    };
    let currentJournal = existing
      ? journal
      : { ...journal, removals: [...journal.removals, receipt] };
    try {
      if (!existing) await this.options.journal.save(currentJournal);
      const [treeActive, terminalActive] = await Promise.all([
        this.options.oriaCore.hasActiveSessionTree(owner),
        this.options.terminalUsage.hasActiveTerminal(binding.worktreeRoot),
      ]);
      if (lease.hasReaders() || treeActive || terminalActive) {
        if (!existing) await this.options.journal.save(journal);
        lease.rollback();
        return { ok: false, reason: 'task-active' };
      }
      if (receipt.stage === 'fenced') {
        currentJournal = this.withRemovalStage(currentJournal, binding.id, 'remove-authorized');
        await this.options.journal.save(currentJournal);
      }
      try {
        await this.options.worktrees.remove(binding.id);
      } catch (removeError) {
        if (await this.options.pathExists(binding.worktreeRoot)) throw removeError;
        await this.options.worktrees.finalizeMissingRemoval(binding.id, binding.worktreeRoot);
      }
      lease.complete();
      currentJournal = this.withRemovalStage(currentJournal, binding.id, 'worktree-removed');
      await this.options.journal.save(currentJournal);
      return this.deleteSessionAndClear(request, owner, currentJournal);
    } catch (error) {
      lease.complete();
      const removed = currentJournal.removals.some(
        (item) => item.bindingId === binding.id && item.stage === 'worktree-removed'
      );
      return {
        ok: false,
        reason: removed ? 'partial-cleanup' : 'remove-failed',
        worktreeRemoved: removed || undefined,
        error: message(error),
      };
    }
  }

  private async deleteSessionAndClear(
    request: OriaCoreWorktreeDeleteRequest,
    owner: OriaCoreManagedWorktreeOwner,
    journal: WorktreeTaskCoordinatorJournal
  ): Promise<OriaCoreWorktreeTaskResult> {
    try {
      await this.deleteDurableOwnerAndClearReceipt(
        request.ownerId,
        owner,
        request.bindingId,
        journal
      );
      return { ok: true, owner, worktreeRemoved: true };
    } catch (error) {
      return {
        ok: false,
        reason: 'partial-cleanup',
        owner,
        worktreeRemoved: true,
        error: message(error),
      };
    }
  }

  private async deleteDurableOwnerAndClearReceipt(
    ownerId: number,
    owner: OriaCoreManagedWorktreeOwner,
    bindingId: string,
    journal: WorktreeTaskCoordinatorJournal
  ): Promise<WorktreeTaskCoordinatorJournal> {
    if (await this.options.oriaCore.durableSessionExists(owner)) {
      await this.options.oriaCore.deleteDurableSession(ownerId, owner);
    }
    const cleared = {
      ...journal,
      removals: journal.removals.filter((item) => item.bindingId !== bindingId),
    };
    await this.options.journal.save(cleared);
    return cleared;
  }

  private withRemovalStage(
    journal: WorktreeTaskCoordinatorJournal,
    bindingId: string,
    stage: WorktreeRemovalReceipt['stage']
  ): WorktreeTaskCoordinatorJournal {
    return {
      ...journal,
      removals: journal.removals.map((item) =>
        item.bindingId === bindingId ? { ...item, stage, updatedAt: this.now() } : item
      ),
    };
  }

  private async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operationQueue;
    let release!: () => void;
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
