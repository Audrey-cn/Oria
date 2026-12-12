import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ChangeComment, ChangesState, ChangeStatus } from './types';

/**
 * Root for all change-tracker runtime metadata (Electron's userData directory).
 * Workspace data is isolated below a canonical-root hash bucket so Oria never
 * dirties the repository it is reviewing.
 */
let globalMetadataDir: string | null = null;
const workspaceMutationTails = new Map<string, Promise<void>>();

export function setChangeTrackerMetadataDir(dir: string | null): void {
  globalMetadataDir = dir ? canonicalizePotentialPath(dir) : null;
}

/** @deprecated Kept for callers/tests from the earlier archive implementation. */
export const setChangesArchiveDir = setChangeTrackerMetadataDir;

export function canonicalizeWorkspaceRoot(rootPath: string): string {
  return canonicalizePotentialPath(rootPath);
}

function canonicalizePath(inputPath: string): string {
  const resolvedPath = resolve(inputPath);
  let canonicalPath: string;
  try {
    canonicalPath = realpathSync.native(resolvedPath);
  } catch {
    canonicalPath = resolvedPath;
  }
  return process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath;
}

function canonicalizePotentialPath(inputPath: string): string {
  const resolvedPath = resolve(inputPath);
  const missingSegments: string[] = [];
  let currentPath = resolvedPath;

  while (true) {
    try {
      const canonicalAncestor = realpathSync.native(currentPath);
      const canonicalPath = resolve(canonicalAncestor, ...missingSegments.reverse());
      return process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath;
    } catch {
      const parent = dirname(currentPath);
      if (parent === currentPath) return canonicalizePath(resolvedPath);
      missingSegments.push(basename(currentPath));
      currentPath = parent;
    }
  }
}

export function workspaceMetadataDir(rootPath: string): string | null {
  if (!globalMetadataDir) return null;
  const canonicalRoot = canonicalizeWorkspaceRoot(rootPath);
  const hash = createHash('sha256').update(canonicalRoot).digest('hex');
  const directory = join(globalMetadataDir, 'change-tracker', 'workspaces', hash);
  return isSameOrInside(canonicalRoot, directory) ? null : directory;
}

export function requireWorkspaceMetadataDir(rootPath: string): string {
  const directory = workspaceMetadataDir(rootPath);
  if (!directory) {
    throw new Error(
      globalMetadataDir
        ? 'Change-tracker metadata directory must be outside the selected workspace.'
        : 'Change-tracker metadata directory is not initialized.'
    );
  }
  return directory;
}

/** Reject symlinked or traversed userData paths before they can reach a repo. */
export function assertWorkspaceMetadataBoundary(rootPath: string, targetPath: string): void {
  const workspaceDir = requireWorkspaceMetadataDir(rootPath);
  if (!globalMetadataDir) throw new Error('Change-tracker metadata directory is not initialized.');

  const metadataBase = canonicalizePotentialPath(
    join(globalMetadataDir, 'change-tracker', 'workspaces')
  );
  const canonicalBucket = canonicalizePotentialPath(workspaceDir);
  const canonicalTarget = canonicalizePotentialPath(targetPath);
  const canonicalRoot = canonicalizeWorkspaceRoot(rootPath);
  if (
    !isSameOrInside(globalMetadataDir, metadataBase) ||
    !isSameOrInside(metadataBase, canonicalBucket) ||
    !isSameOrInside(canonicalBucket, canonicalTarget) ||
    isSameOrInside(canonicalRoot, canonicalTarget)
  ) {
    throw new Error('Change-tracker metadata storage boundary is unsafe.');
  }
}

/** Resolve a relative workspace path without allowing it to escape the root. */
export function resolveInsideWorkspace(rootPath: string, relativePath: string): string | null {
  if (!relativePath || isAbsolute(relativePath)) return null;
  const root = resolve(rootPath);
  const target = resolve(root, relativePath);
  const fromRoot = relative(root, target);
  const canonicalRoot = canonicalizeWorkspaceRoot(rootPath);
  const canonicalTarget = canonicalizePotentialPath(target);
  if (
    fromRoot === '' ||
    !isSameOrInside(root, target) ||
    !isSameOrInside(canonicalRoot, canonicalTarget)
  ) {
    return null;
  }
  return target;
}

function previousArchiveFileForRoot(rootPath: string): string | null {
  if (!globalMetadataDir) return null;
  const hash = createHash('sha1').update(resolve(rootPath)).digest('hex').slice(0, 16);
  const archiveFile = join(globalMetadataDir, 'changesets', `${hash}.json`);
  return isSameOrInside(canonicalizeWorkspaceRoot(rootPath), archiveFile) ? null : archiveFile;
}

function isSameOrInside(rootPath: string, targetPath: string): boolean {
  const fromRoot = relative(rootPath, targetPath);
  return (
    fromRoot === '' ||
    (fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot))
  );
}

function assertGlobalMetadataBoundary(rootPath: string, targetPath: string): void {
  if (!globalMetadataDir) throw new Error('Change-tracker metadata directory is not initialized.');
  const canonicalTarget = canonicalizePotentialPath(targetPath);
  if (
    !isSameOrInside(globalMetadataDir, canonicalTarget) ||
    isSameOrInside(canonicalizeWorkspaceRoot(rootPath), canonicalTarget)
  ) {
    throw new Error('Change-tracker metadata storage boundary is unsafe.');
  }
}

export class PersistenceManager {
  private readonly rootPath: string;

  constructor(rootPath: string) {
    this.rootPath = rootPath;
  }

  async load(): Promise<ChangesState | null> {
    const workspaceDir = workspaceMetadataDir(this.rootPath);
    const canonicalRoot = canonicalizeWorkspaceRoot(this.rootPath);

    if (workspaceDir) {
      const currentFile = join(workspaceDir, 'review', 'changes.json');
      assertWorkspaceMetadataBoundary(this.rootPath, currentFile);
      const current = await readState(currentFile);
      if (current.kind === 'invalid') {
        throw new Error('Current change-tracker review state is corrupt.');
      }
      if (current.kind === 'ok') {
        if (canonicalizeWorkspaceRoot(current.state.rootPath) !== canonicalRoot) {
          throw new Error('Current change-tracker review state belongs to another workspace.');
        }
        return current.state;
      }
    }

    const previousArchive = previousArchiveFileForRoot(this.rootPath);
    const legacyFile = resolveInsideWorkspace(this.rootPath, '.newcc/changes.json');
    const legacyCandidates = [previousArchive, legacyFile];
    for (const candidate of legacyCandidates) {
      if (!candidate) continue;
      if (candidate === previousArchive) assertGlobalMetadataBoundary(this.rootPath, candidate);
      const legacy = await readState(candidate);
      if (legacy.kind !== 'ok') continue;
      if (canonicalizeWorkspaceRoot(legacy.state.rootPath) === canonicalRoot) return legacy.state;
    }
    return null;
  }

  async save(state: ChangesState): Promise<void> {
    await withWorkspaceMutation(this.rootPath, () => this.saveUnlocked(state));
  }

  private async saveUnlocked(state: ChangesState): Promise<void> {
    if (canonicalizeWorkspaceRoot(state.rootPath) !== canonicalizeWorkspaceRoot(this.rootPath)) {
      throw new Error('Change-tracker state belongs to another workspace.');
    }
    const stateFile = join(requireWorkspaceMetadataDir(this.rootPath), 'review', 'changes.json');
    const dir = dirname(stateFile);
    assertWorkspaceMetadataBoundary(this.rootPath, dir);
    await mkdir(dir, { recursive: true });
    assertWorkspaceMetadataBoundary(this.rootPath, dir);
    assertWorkspaceMetadataBoundary(this.rootPath, stateFile);
    const serialized = JSON.stringify(state, null, 2);
    const temporaryFile = join(dir, `.changes-${process.pid}-${randomUUID()}.tmp`);
    assertWorkspaceMetadataBoundary(this.rootPath, temporaryFile);
    try {
      await writeFile(temporaryFile, serialized, {
        encoding: 'utf-8',
        flag: 'wx',
        mode: 0o600,
      });
      assertWorkspaceMetadataBoundary(this.rootPath, temporaryFile);
      await rename(temporaryFile, stateFile);
    } catch (error) {
      await rm(temporaryFile, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async updateChange(filePath: string, status: ChangeStatus, diff?: string): Promise<void> {
    await withWorkspaceMutation(this.rootPath, async () => {
      const state = (await this.load()) || this.createInitialState();
      state.changes[filePath] = {
        status,
        timestamp: new Date().toISOString(),
        diff,
      };
      state.updatedAt = new Date().toISOString();
      await this.saveUnlocked(state);
    });
  }

  async saveHunkStatus(filePath: string, hunkIndex: number, status: ChangeStatus): Promise<void> {
    await withWorkspaceMutation(this.rootPath, async () => {
      const state = (await this.load()) || this.createInitialState();
      if (!state.hunks) state.hunks = {};
      if (!state.hunks[filePath]) state.hunks[filePath] = {};
      state.hunks[filePath][hunkIndex] = status;
      state.updatedAt = new Date().toISOString();
      await this.saveUnlocked(state);
    });
  }

  async batchUpdate(
    updates: Array<{ filePath: string; status: ChangeStatus; diff?: string }>
  ): Promise<void> {
    await withWorkspaceMutation(this.rootPath, async () => {
      const state = (await this.load()) || this.createInitialState();
      const now = new Date().toISOString();

      for (const update of updates) {
        state.changes[update.filePath] = {
          status: update.status,
          timestamp: now,
          diff: update.diff,
        };
      }

      state.updatedAt = now;
      await this.saveUnlocked(state);
    });
  }

  // ── review comments ─────────────────────────────────────────────

  async addComment(
    comment: Omit<ChangeComment, 'id' | 'createdAt'> & { id?: string }
  ): Promise<ChangeComment> {
    return withWorkspaceMutation(this.rootPath, async () => {
      const state = (await this.load()) || this.createInitialState();
      if (!state.comments) state.comments = {};
      const stored: ChangeComment = {
        ...comment,
        id: comment.id ?? randomUUID(),
        createdAt: new Date().toISOString(),
      };
      const list = state.comments[comment.filePath] ?? [];
      list.push(stored);
      state.comments[comment.filePath] = list;
      state.updatedAt = stored.createdAt;
      await this.saveUnlocked(state);
      return stored;
    });
  }

  async listComments(filePath?: string): Promise<ChangeComment[]> {
    const state = await this.load();
    if (!state?.comments) return [];
    if (filePath) return state.comments[filePath] ?? [];
    return Object.values(state.comments).flat();
  }

  async setCommentResolved(commentId: string, resolved: boolean): Promise<boolean> {
    return withWorkspaceMutation(this.rootPath, async () => {
      const state = await this.load();
      if (!state?.comments) return false;
      for (const list of Object.values(state.comments)) {
        const target = list.find((item) => item.id === commentId);
        if (target) {
          target.resolved = resolved;
          state.updatedAt = new Date().toISOString();
          await this.saveUnlocked(state);
          return true;
        }
      }
      return false;
    });
  }

  async deleteComment(commentId: string): Promise<boolean> {
    return withWorkspaceMutation(this.rootPath, async () => {
      const state = await this.load();
      if (!state?.comments) return false;
      for (const [filePath, list] of Object.entries(state.comments)) {
        const next = list.filter((item) => item.id !== commentId);
        if (next.length !== list.length) {
          state.comments[filePath] = next;
          state.updatedAt = new Date().toISOString();
          await this.saveUnlocked(state);
          return true;
        }
      }
      return false;
    });
  }

  async clear(): Promise<void> {
    await withWorkspaceMutation(this.rootPath, async () => {
      // Persist an empty current state as a tombstone so read-only legacy state
      // is not revived after an explicit user clear.
      await this.saveUnlocked(this.createInitialState());

      const previousArchive = previousArchiveFileForRoot(this.rootPath);
      if (previousArchive) {
        assertGlobalMetadataBoundary(this.rootPath, previousArchive);
        await rm(previousArchive, { force: true });
      }
    });
  }

  private createInitialState(): ChangesState {
    return {
      version: '1.0',
      rootPath: this.rootPath,
      changes: {},
      updatedAt: new Date().toISOString(),
    };
  }
}

async function withWorkspaceMutation<T>(rootPath: string, operation: () => Promise<T>): Promise<T> {
  const key = canonicalizeWorkspaceRoot(rootPath);
  const previousTail = workspaceMutationTails.get(key) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const currentGate = new Promise<void>((resolveGate) => {
    releaseCurrent = resolveGate;
  });
  const currentTail = previousTail.then(() => currentGate);
  workspaceMutationTails.set(key, currentTail);

  await previousTail;
  try {
    return await operation();
  } finally {
    releaseCurrent();
    if (workspaceMutationTails.get(key) === currentTail) workspaceMutationTails.delete(key);
  }
}

type ReadStateResult =
  { kind: 'missing' } | { kind: 'invalid' } | { kind: 'ok'; state: ChangesState };

async function readState(file: string): Promise<ReadStateResult> {
  try {
    const content = await readFile(file, 'utf-8');
    const value: unknown = JSON.parse(content);
    if (!value || typeof value !== 'object') return { kind: 'invalid' };
    const state = value as Record<string, unknown>;
    if (
      typeof state.version !== 'string' ||
      typeof state.rootPath !== 'string' ||
      !state.changes ||
      typeof state.changes !== 'object' ||
      Array.isArray(state.changes) ||
      typeof state.updatedAt !== 'string'
    ) {
      return { kind: 'invalid' };
    }
    return { kind: 'ok', state: state as unknown as ChangesState };
  } catch (error) {
    if (isMissingFileError(error)) return { kind: 'missing' };
    return { kind: 'invalid' };
  }
}

function isMissingFileError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return true;
  return error instanceof Error && error.message.includes('ENOENT');
}
