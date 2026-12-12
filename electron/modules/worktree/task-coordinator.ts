import path from 'node:path';
import type { ChatSessionDB, ProjectDB } from '../../services/database-types';
import type {
  CreateManagedWorktreeRequest,
  OriaCoreManagedWorktreeOwner,
  ManagedWorktreeBinding,
} from './types';
import type { WorktreeTaskGate } from './task-gate';

export interface WorktreeTaskCoordinatorStore {
  getAllProjects(): Promise<ProjectDB[]>;
  getAllSessions(): Promise<ChatSessionDB[]>;
  getArchivedSessions(): Promise<ChatSessionDB[]>;
  getSessionById(sessionId: string): Promise<ChatSessionDB | undefined>;
  deleteSession(sessionId: string): Promise<void>;
}

export interface WorktreeTaskLifecycle {
  create(request: CreateManagedWorktreeRequest): Promise<ManagedWorktreeBinding>;
  list(): Promise<ManagedWorktreeBinding[]>;
  reconcile(): Promise<ManagedWorktreeBinding[]>;
  remove(bindingId: string): Promise<void>;
  finalizeMissingRemoval(bindingId: string, expectedWorktreeRoot: string): Promise<void>;
}

export interface WorktreeTaskUsage {
  hasActiveAgent(sessionId: string): Promise<boolean>;
  hasActiveTerminal(worktreeRoot: string): Promise<boolean>;
}

export interface WorktreeCreationReceipt {
  id: string;
  bindingId: string;
  projectId: string;
  worktreeRoot: string;
  createdAt: string;
  owner?: OriaCoreManagedWorktreeOwner;
  cleanupFailed?: boolean;
}

export interface WorktreeRemovalReceipt {
  sessionId: string;
  bindingId: string;
  worktreeRoot: string;
  stage: WorktreeRemovalStage;
  createdAt: string;
  updatedAt: string;
  owner?: OriaCoreManagedWorktreeOwner;
}

export type WorktreeRemovalStage = 'fenced' | 'remove-authorized' | 'worktree-removed';

export interface WorktreeTaskCoordinatorJournal {
  version: 1;
  creations: WorktreeCreationReceipt[];
  removals: WorktreeRemovalReceipt[];
}

export interface WorktreeTaskCoordinatorJournalStore {
  load(): Promise<WorktreeTaskCoordinatorJournal>;
  save(journal: WorktreeTaskCoordinatorJournal): Promise<void>;
}

export interface WorktreeTaskBindingSnapshot extends ManagedWorktreeBinding {
  ownerSessionId?: string;
  recovery?: 'unowned';
}

export type WorktreeTaskFailure =
  | 'project-missing'
  | 'create-failed'
  | 'cleanup-failed'
  | 'claim-missing'
  | 'session-missing'
  | 'session-mismatch'
  | 'binding-missing'
  | 'binding-not-ready'
  | 'task-active'
  | 'remove-failed'
  | 'partial-cleanup'
  | 'cleanup-receipt-missing'
  | 'removal-incomplete';

export interface WorktreeTaskResult {
  ok: boolean;
  reason?: WorktreeTaskFailure;
  error?: string;
  creationId?: string;
  sessionId?: string;
  binding?: ManagedWorktreeBinding;
  bindings?: WorktreeTaskBindingSnapshot[];
  worktreeRemoved?: boolean;
}

export interface WorktreeTaskCoordinatorOptions {
  database: WorktreeTaskCoordinatorStore;
  worktrees: WorktreeTaskLifecycle;
  journal: WorktreeTaskCoordinatorJournalStore;
  gate: WorktreeTaskGate;
  usage: WorktreeTaskUsage;
  pathExists: (candidate: string) => Promise<boolean>;
  createId: () => string;
  now?: () => string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function samePath(left: string | null | undefined, right: string | null | undefined): boolean {
  return Boolean(left && right && path.resolve(left) === path.resolve(right));
}

function ownsBinding(session: ChatSessionDB, binding: ManagedWorktreeBinding): boolean {
  return (
    session.session_kind !== 'subagent' &&
    session.workspace_kind === 'project' &&
    session.worktree_binding_id === binding.id &&
    samePath(session.workspace_root, binding.worktreeRoot)
  );
}

export class WorktreeTaskCoordinator {
  private readonly database: WorktreeTaskCoordinatorStore;
  private readonly worktrees: WorktreeTaskLifecycle;
  private readonly journalStore: WorktreeTaskCoordinatorJournalStore;
  private readonly gate: WorktreeTaskGate;
  private readonly usage: WorktreeTaskUsage;
  private readonly pathExists: (candidate: string) => Promise<boolean>;
  private readonly createId: () => string;
  private readonly now: () => string;
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(options: WorktreeTaskCoordinatorOptions) {
    this.database = options.database;
    this.worktrees = options.worktrees;
    this.journalStore = options.journal;
    this.gate = options.gate;
    this.usage = options.usage;
    this.pathExists = options.pathExists;
    this.createId = options.createId;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  beginCreate(request: {
    projectId: string;
    baseRef: string;
    branchName: string;
  }): Promise<WorktreeTaskResult> {
    return this.runExclusive(async () => {
      const project = (await this.database.getAllProjects()).find(
        (candidate) => candidate.id === request.projectId
      );
      if (!project) return { ok: false, reason: 'project-missing' };

      let binding: ManagedWorktreeBinding;
      try {
        binding = await this.worktrees.create({
          repoRoot: project.root_path,
          baseRef: request.baseRef,
          branchName: request.branchName,
        });
      } catch (error) {
        return { ok: false, reason: 'create-failed', error: errorMessage(error) };
      }

      const creationId = this.createId();
      try {
        const journal = await this.journalStore.load();
        await this.journalStore.save({
          ...journal,
          creations: [
            ...journal.creations,
            {
              id: creationId,
              bindingId: binding.id,
              projectId: project.id,
              worktreeRoot: binding.worktreeRoot,
              createdAt: this.now(),
            },
          ],
        });
      } catch (error) {
        try {
          await this.worktrees.remove(binding.id);
          return { ok: false, reason: 'create-failed', error: errorMessage(error) };
        } catch (cleanupError) {
          return {
            ok: false,
            reason: 'cleanup-failed',
            error: `${errorMessage(error)}; ${errorMessage(cleanupError)}`,
          };
        }
      }

      return { ok: true, creationId, binding };
    });
  }

  persistSessionWithClaim(
    request: {
      sessionId: string;
      projectId: string;
      bindingId: string;
      workspaceRoot: string;
    },
    persist: () => Promise<void>
  ): Promise<WorktreeTaskResult> {
    return this.runExclusive(async () => {
      const journal = await this.journalStore.load();
      const receipt = journal.creations.find((item) => item.bindingId === request.bindingId);
      if (!receipt) return { ok: false, reason: 'claim-missing' };
      if (
        receipt.projectId !== request.projectId ||
        !samePath(receipt.worktreeRoot, request.workspaceRoot)
      ) {
        return { ok: false, reason: 'session-mismatch' };
      }
      if (await this.database.getSessionById(request.sessionId)) {
        return { ok: false, reason: 'session-mismatch' };
      }
      try {
        await persist();
      } catch (error) {
        return { ok: false, reason: 'create-failed', error: errorMessage(error) };
      }
      return { ok: true, sessionId: request.sessionId };
    });
  }

  finalizeCreate(request: { creationId: string; sessionId: string }): Promise<WorktreeTaskResult> {
    return this.runExclusive(async () => {
      const journal = await this.journalStore.load();
      const receipt = journal.creations.find((item) => item.id === request.creationId);
      if (!receipt) return { ok: false, reason: 'claim-missing' };
      const session = await this.database.getSessionById(request.sessionId);
      if (!session) return { ok: false, reason: 'session-missing' };
      if (
        session.session_kind === 'subagent' ||
        session.project_id !== receipt.projectId ||
        session.worktree_binding_id !== receipt.bindingId ||
        !samePath(session.workspace_root, receipt.worktreeRoot)
      ) {
        return { ok: false, reason: 'session-mismatch' };
      }
      await this.journalStore.save({
        ...journal,
        creations: journal.creations.filter((item) => item.id !== receipt.id),
      });
      return { ok: true, sessionId: session.id };
    });
  }

  abortCreate(creationId: string): Promise<WorktreeTaskResult> {
    return this.runExclusive(async () => {
      const journal = await this.journalStore.load();
      const receipt = journal.creations.find((item) => item.id === creationId);
      if (!receipt) return { ok: false, reason: 'claim-missing' };
      const sessions = [
        ...(await this.database.getAllSessions()),
        ...(await this.database.getArchivedSessions()),
      ];
      if (sessions.some((item) => item.worktree_binding_id === receipt.bindingId)) {
        return { ok: false, reason: 'session-mismatch' };
      }
      try {
        await this.worktrees.remove(receipt.bindingId);
      } catch (error) {
        return { ok: false, reason: 'cleanup-failed', error: errorMessage(error) };
      }
      await this.journalStore.save({
        ...journal,
        creations: journal.creations.filter((item) => item.id !== creationId),
      });
      return { ok: true, worktreeRemoved: true };
    });
  }

  reconcile(): Promise<WorktreeTaskResult> {
    return this.runExclusive(async () => {
      const [reconciledBindings, activeSessions, archivedSessions, journal] = await Promise.all([
        this.worktrees.reconcile(),
        this.database.getAllSessions(),
        this.database.getArchivedSessions(),
        this.journalStore.load(),
      ]);
      let bindings = reconciledBindings;
      const sessions = [...activeSessions, ...archivedSessions];
      const owners = new Map<string, ChatSessionDB>();
      for (const binding of bindings) {
        const owner = sessions.find((candidate) => ownsBinding(candidate, binding));
        if (owner) owners.set(binding.id, owner);
      }

      const remainingCreations: WorktreeCreationReceipt[] = [];
      for (const receipt of journal.creations) {
        if (owners.has(receipt.bindingId)) continue;
        const pendingBinding = bindings.find((binding) => binding.id === receipt.bindingId);
        if (!(await this.pathExists(receipt.worktreeRoot))) {
          if (pendingBinding) {
            try {
              await this.worktrees.finalizeMissingRemoval(receipt.bindingId, receipt.worktreeRoot);
              bindings = bindings.filter((binding) => binding.id !== receipt.bindingId);
              continue;
            } catch {
              remainingCreations.push(receipt);
              continue;
            }
          }
          continue;
        }
        remainingCreations.push(receipt);
      }
      if (remainingCreations.length !== journal.creations.length) {
        await this.journalStore.save({ ...journal, creations: remainingCreations });
      }

      const snapshots = bindings.map((binding): WorktreeTaskBindingSnapshot => {
        const owner = owners.get(binding.id);
        const removal = journal.removals.find((item) => item.bindingId === binding.id);
        if (removal && removal.stage !== 'worktree-removed') {
          return { ...binding, state: 'removing', ownerSessionId: removal.sessionId };
        }
        if (!owner) {
          return { ...binding, state: 'orphaned', recovery: 'unowned' };
        }
        return { ...binding, ownerSessionId: owner.id };
      });
      return { ok: true, bindings: snapshots };
    });
  }

  deleteTask(sessionId: string): Promise<WorktreeTaskResult> {
    return this.runExclusive(async () => {
      const journal = await this.journalStore.load();
      const existingReceipt = journal.removals.find((item) => item.sessionId === sessionId);
      if (existingReceipt) return this.retryCleanupExclusive(sessionId, journal);

      const session = await this.database.getSessionById(sessionId);
      if (
        !session ||
        session.session_kind === 'subagent' ||
        !session.worktree_binding_id ||
        !session.workspace_root
      ) {
        return { ok: false, reason: 'session-missing' };
      }
      const binding = (await this.worktrees.reconcile()).find(
        (candidate) => candidate.id === session.worktree_binding_id
      );
      if (!binding || !ownsBinding(session, binding)) {
        return { ok: false, reason: 'binding-missing' };
      }
      if (binding.state !== 'ready') {
        return { ok: false, reason: 'binding-not-ready', error: binding.state };
      }
      const removalLease = this.gate.beginRemoval(binding.id);
      const now = this.now();
      const receipt: WorktreeRemovalReceipt = {
        sessionId,
        bindingId: binding.id,
        worktreeRoot: binding.worktreeRoot,
        stage: 'fenced',
        createdAt: now,
        updatedAt: now,
      };
      const fencedJournal = { ...journal, removals: [...journal.removals, receipt] };
      try {
        await this.journalStore.save(fencedJournal);
      } catch (error) {
        removalLease.rollback();
        return { ok: false, reason: 'remove-failed', error: errorMessage(error) };
      }

      let agentActive: boolean;
      let terminalActive: boolean;
      try {
        [agentActive, terminalActive] = await Promise.all([
          this.usage.hasActiveAgent(sessionId),
          this.usage.hasActiveTerminal(binding.worktreeRoot),
        ]);
      } catch (error) {
        removalLease.complete();
        return { ok: false, reason: 'removal-incomplete', error: errorMessage(error) };
      }
      if (removalLease.hasReaders() || agentActive || terminalActive) {
        try {
          await this.journalStore.save(journal);
        } catch (error) {
          removalLease.complete();
          return { ok: false, reason: 'removal-incomplete', error: errorMessage(error) };
        }
        removalLease.rollback();
        return { ok: false, reason: 'task-active' };
      }

      const authorizedJournal = this.withRemovalStage(
        fencedJournal,
        sessionId,
        'remove-authorized'
      );
      try {
        await this.journalStore.save(authorizedJournal);
      } catch (error) {
        removalLease.complete();
        return { ok: false, reason: 'removal-incomplete', error: errorMessage(error) };
      }

      try {
        await this.worktrees.remove(binding.id);
      } catch (error) {
        let pathStillExists: boolean;
        try {
          pathStillExists = await this.pathExists(receipt.worktreeRoot);
        } catch (pathError) {
          removalLease.complete();
          return {
            ok: false,
            reason: 'partial-cleanup',
            error: `${errorMessage(error)}; ${errorMessage(pathError)}`,
          };
        }
        if (pathStillExists) {
          removalLease.complete();
          return { ok: false, reason: 'remove-failed', error: errorMessage(error) };
        }
        try {
          await this.worktrees.finalizeMissingRemoval(binding.id, binding.worktreeRoot);
        } catch (recoveryError) {
          removalLease.complete();
          return {
            ok: false,
            reason: 'partial-cleanup',
            worktreeRemoved: true,
            error: `${errorMessage(error)}; ${errorMessage(recoveryError)}`,
          };
        }
      }
      removalLease.complete();
      return this.finishRemovedWorktree(sessionId, authorizedJournal);
    });
  }

  retryTaskRecordCleanup(sessionId: string): Promise<WorktreeTaskResult> {
    return this.runExclusive(async () => {
      const journal = await this.journalStore.load();
      return this.retryCleanupExclusive(sessionId, journal);
    });
  }

  private async retryCleanupExclusive(
    sessionId: string,
    journal: WorktreeTaskCoordinatorJournal
  ): Promise<WorktreeTaskResult> {
    const receipt = journal.removals.find((item) => item.sessionId === sessionId);
    if (!receipt) return { ok: false, reason: 'cleanup-receipt-missing' };
    const removalLease = this.gate.beginRemoval(receipt.bindingId);
    if (receipt.stage !== 'worktree-removed') {
      const session = await this.database.getSessionById(sessionId);
      if (!session) {
        removalLease.complete();
        return { ok: false, reason: 'session-missing' };
      }
      if (
        session.worktree_binding_id !== receipt.bindingId ||
        !samePath(session.workspace_root, receipt.worktreeRoot)
      ) {
        removalLease.complete();
        return { ok: false, reason: 'removal-incomplete' };
      }

      const pathStillExists = await this.pathExists(receipt.worktreeRoot);
      let binding: ManagedWorktreeBinding | undefined;
      if (pathStillExists) {
        binding = (await this.worktrees.reconcile()).find((item) => item.id === receipt.bindingId);
        if (!binding || !ownsBinding(session, binding)) {
          removalLease.complete();
          return { ok: false, reason: 'removal-incomplete' };
        }
        if (binding.state !== 'ready' && binding.state !== 'removing') {
          removalLease.complete();
          return { ok: false, reason: 'binding-not-ready', error: binding.state };
        }
      }

      let authorizedJournal = journal;
      if (receipt.stage === 'fenced') {
        const [agentActive, terminalActive] = await Promise.all([
          this.usage.hasActiveAgent(sessionId),
          this.usage.hasActiveTerminal(receipt.worktreeRoot),
        ]);
        if (removalLease.hasReaders() || agentActive || terminalActive) {
          removalLease.complete();
          return { ok: false, reason: 'task-active' };
        }

        authorizedJournal = this.withRemovalStage(journal, sessionId, 'remove-authorized');
        try {
          await this.journalStore.save(authorizedJournal);
        } catch (error) {
          removalLease.complete();
          return { ok: false, reason: 'removal-incomplete', error: errorMessage(error) };
        }
      }

      if (pathStillExists) {
        try {
          await this.worktrees.remove(receipt.bindingId);
        } catch (error) {
          if (await this.pathExists(receipt.worktreeRoot)) {
            removalLease.complete();
            return { ok: false, reason: 'remove-failed', error: errorMessage(error) };
          }
          try {
            await this.worktrees.finalizeMissingRemoval(receipt.bindingId, receipt.worktreeRoot);
          } catch (recoveryError) {
            removalLease.complete();
            return {
              ok: false,
              reason: 'partial-cleanup',
              worktreeRemoved: true,
              error: `${errorMessage(error)}; ${errorMessage(recoveryError)}`,
            };
          }
        }
      } else {
        try {
          await this.worktrees.finalizeMissingRemoval(receipt.bindingId, receipt.worktreeRoot);
        } catch (error) {
          removalLease.complete();
          return {
            ok: false,
            reason: 'partial-cleanup',
            worktreeRemoved: true,
            error: errorMessage(error),
          };
        }
      }
      removalLease.complete();
      return this.finishRemovedWorktree(sessionId, authorizedJournal);
    }
    removalLease.complete();
    return this.deleteSessionRecord(sessionId, journal);
  }

  private async finishRemovedWorktree(
    sessionId: string,
    journal: WorktreeTaskCoordinatorJournal
  ): Promise<WorktreeTaskResult> {
    const removedJournal: WorktreeTaskCoordinatorJournal = {
      ...journal,
      removals: journal.removals.map((item) =>
        item.sessionId === sessionId
          ? { ...item, stage: 'worktree-removed' as const, updatedAt: this.now() }
          : item
      ),
    };
    try {
      await this.journalStore.save(removedJournal);
    } catch (error) {
      return {
        ok: false,
        reason: 'partial-cleanup',
        worktreeRemoved: true,
        error: errorMessage(error),
      };
    }
    return this.deleteSessionRecord(sessionId, removedJournal);
  }

  private withRemovalStage(
    journal: WorktreeTaskCoordinatorJournal,
    sessionId: string,
    stage: WorktreeRemovalStage
  ): WorktreeTaskCoordinatorJournal {
    return {
      ...journal,
      removals: journal.removals.map((item) =>
        item.sessionId === sessionId ? { ...item, stage, updatedAt: this.now() } : item
      ),
    };
  }

  private async deleteSessionRecord(
    sessionId: string,
    journal: WorktreeTaskCoordinatorJournal
  ): Promise<WorktreeTaskResult> {
    try {
      await this.database.deleteSession(sessionId);
    } catch (error) {
      return {
        ok: false,
        reason: 'partial-cleanup',
        worktreeRemoved: true,
        error: errorMessage(error),
      };
    }
    await this.journalStore.save({
      ...journal,
      removals: journal.removals.filter((item) => item.sessionId !== sessionId),
    });
    return { ok: true, sessionId, worktreeRemoved: true };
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
