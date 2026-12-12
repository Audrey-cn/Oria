import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { app, shell } from 'electron';
import { readFile, rm, writeFile } from 'fs/promises';
import path from 'path';
import { promisify } from 'util';

import type {
  ChangeComment,
  ChangeSnapshot,
  ChangeSummary,
  ChangeStatus,
  DiffHunk,
  FileChange,
  FileChangeActionResult,
  FileDiffPreview,
  FileStageState,
  ChangesState,
  HunkActionResult,
  BatchActionResult,
} from './types';
import { PersistenceManager } from './persistence';
import {
  readGitStatus,
  readGitStatusLine,
  readGitDiff,
  readGitNumstat,
  readGitStageState,
  restoreGitFile,
  stageGitFile,
  unstageGitFile,
} from './git-client';
import {
  parseHunkRanges,
  buildReverseHunkPatch,
  parseHunkHeaders,
  compareMaps,
  countDiffLines,
  createUnifiedDiff,
  statusToKind,
  formatSummary,
} from './diff-parser';
import {
  captureFilesystem,
  saveSnapshotFiles,
  restoreSnapshotFile,
  readSnapshotFileContent,
  pruneSnapshots,
} from './snapshot-manager';

class ChangeTrackerService {
  async capture(rootPath: string): Promise<ChangeSnapshot | undefined> {
    const normalizedRoot = path.resolve(rootPath);
    const gitFiles = await readGitStatus(normalizedRoot);
    if (gitFiles) {
      return {
        rootPath: normalizedRoot,
        backend: 'git',
        capturedAt: new Date().toISOString(),
        files: gitFiles,
      };
    }

    const files = await captureFilesystem(normalizedRoot);
    await saveSnapshotFiles(normalizedRoot, files);
    // Keep only the few most recent snapshots so .newcc-snapshots doesn't grow
    // unbounded across runs.
    await pruneSnapshots(normalizedRoot, 3);
    return {
      rootPath: normalizedRoot,
      backend: 'filesystem',
      capturedAt: new Date().toISOString(),
      files,
    };
  }

  async diff(before: ChangeSnapshot | undefined): Promise<ChangeSummary | undefined> {
    if (!before) return undefined;

    const after =
      before.backend === 'git'
        ? await readGitStatus(before.rootPath)
        : await captureFilesystem(before.rootPath);
    if (!after) return undefined;

    const changedFiles = compareMaps(before.files, after);

    if (before.backend === 'git') {
      const numstat = await readGitNumstat(before.rootPath);
      for (const file of changedFiles) {
        const stat = numstat.get(file.path);
        if (stat) {
          file.additions = stat.additions;
          file.deletions = stat.deletions;
        }
      }
    } else {
      // For filesystem backend, compute additions/deletions from file content diffs
      for (const file of changedFiles) {
        const beforeContent = before.files.get(file.path) ?? '';
        const afterContent = after.get(file.path) ?? '';
        if (beforeContent || afterContent) {
          const stats = countDiffLines(beforeContent, afterContent);
          file.additions = stats.additions;
          file.deletions = stats.deletions;
        }
      }
    }

    return {
      rootPath: before.rootPath,
      backend: before.backend,
      changedFiles,
      summaryText: formatSummary(changedFiles),
    };
  }

  async listChanges(rootPath: string): Promise<ChangeSummary> {
    const normalizedRoot = path.resolve(rootPath);
    const gitFiles = await readGitStatus(normalizedRoot);
    if (!gitFiles) {
      return {
        rootPath: normalizedRoot,
        backend: 'filesystem',
        changedFiles: [],
        summaryText: 'No file changes detected.',
      };
    }

    // No list cap: the UI must be able to show every changed file (incl. the
    // 121st); totals/truncation are surfaced by the caller, not hidden here.
    const changedFiles: FileChange[] = Array.from(gitFiles.entries())
      .map(([filePath, value]): FileChange => ({
        path: filePath,
        kind: statusToKind(value),
      }))
      .sort((a, b) => a.path.localeCompare(b.path));

    const numstat = await readGitNumstat(normalizedRoot);
    for (const file of changedFiles) {
      const stat = numstat.get(file.path);
      if (stat) {
        file.additions = stat.additions;
        file.deletions = stat.deletions;
      }
    }

    return {
      rootPath: normalizedRoot,
      backend: 'git',
      changedFiles,
      summaryText: formatSummary(changedFiles),
    };
  }

  async getFileDiff(
    rootPath: string,
    filePath: string,
    options?: { verifiedFallbackContent: string | null }
  ): Promise<FileDiffPreview> {
    const resolved = this.resolveInsideRoot(rootPath, filePath);
    if (!resolved) {
      return {
        filePath,
        content: 'File is outside the selected workspace.',
        source: 'unavailable',
      };
    }
    const { normalizedRoot, normalizedFile } = resolved;

    const gitDiff = await readGitDiff(normalizedRoot, filePath);
    if (gitDiff) {
      return { filePath, content: gitDiff, source: 'git' };
    }

    // Non-git backend: synthesize a real unified diff from the baseline snapshot
    // (if any) vs. the current file content, so the DiffViewer renders hunks
    // just like git instead of a raw preview.
    const computed = await this.computeFilesystemDiff(
      normalizedRoot,
      normalizedFile,
      filePath,
      options?.verifiedFallbackContent
    );
    if (computed) {
      return { filePath, content: computed, source: 'computed' };
    }

    try {
      const content =
        options === undefined
          ? await readFile(normalizedFile, 'utf8')
          : options.verifiedFallbackContent;
      if (content === null) throw new Error('Workspace file is unavailable.');
      return {
        filePath,
        content: content.slice(0, 24000),
        source: 'preview',
      };
    } catch {
      return {
        filePath,
        content: 'Diff preview is unavailable for this file.',
        source: 'unavailable',
      };
    }
  }

  /**
   * Synthesize a unified diff for a non-git file from its baseline snapshot
   * content vs. the current on-disk content. Returns undefined when no baseline
   * exists (e.g. a brand-new file) or the content is unchanged/unreadable.
   */
  private async computeFilesystemDiff(
    normalizedRoot: string,
    normalizedFile: string,
    filePath: string,
    verifiedCurrent?: string | null
  ): Promise<string | undefined> {
    let current = verifiedCurrent ?? '';
    if (verifiedCurrent === undefined) {
      try {
        current = await readFile(normalizedFile, 'utf8');
      } catch {
        current = ''; // Deleted file → diff against baseline as all-deletions.
      }
    }
    const baseline = (await readSnapshotFileContent(normalizedRoot, filePath)) ?? '';
    if (baseline === current) return undefined;
    const diff = createUnifiedDiff(baseline, current, filePath);
    return diff || undefined;
  }

  async openFile(rootPath: string, filePath: string): Promise<FileChangeActionResult> {
    const resolved = this.resolveInsideRoot(rootPath, filePath);
    if (!resolved) {
      return {
        ok: false,
        action: 'open',
        filePath,
        error: 'File is outside the selected workspace.',
      };
    }

    const error = await shell.openPath(resolved.normalizedFile);
    if (error) {
      return { ok: false, action: 'open', filePath, error };
    }

    return { ok: true, action: 'open', filePath, message: 'File opened.' };
  }

  async acceptFile(rootPath: string, filePath: string): Promise<FileChangeActionResult> {
    const resolved = this.resolveInsideRoot(rootPath, filePath);
    if (!resolved) {
      return {
        ok: false,
        action: 'accept',
        filePath,
        error: 'File is outside the selected workspace.',
      };
    }

    try {
      const persistence = new PersistenceManager(rootPath);
      await persistence.updateChange(filePath, 'accepted');

      return {
        ok: true,
        action: 'accept',
        filePath,
        message: 'Change accepted and marked as completed.',
      };
    } catch (error) {
      return {
        ok: false,
        action: 'accept',
        filePath,
        error: error instanceof Error ? error.message : 'Failed to accept change.',
      };
    }
  }

  async revertFile(rootPath: string, filePath: string): Promise<FileChangeActionResult> {
    const resolved = this.resolveInsideRoot(rootPath, filePath);
    if (!resolved) {
      return {
        ok: false,
        action: 'revert',
        filePath,
        error: 'File is outside the selected workspace.',
      };
    }

    const status = await readGitStatusLine(resolved.normalizedRoot, filePath);
    if (status) {
      try {
        if (status.startsWith('??')) {
          await rm(resolved.normalizedFile, { force: true, recursive: true });
        } else {
          await restoreGitFile(resolved.normalizedRoot, filePath);
        }
        const persistence = new PersistenceManager(rootPath);
        await persistence.updateChange(filePath, 'reverted');
        return { ok: true, action: 'revert', filePath, message: 'File change reverted.' };
      } catch (error) {
        return {
          ok: false,
          action: 'revert',
          filePath,
          error: error instanceof Error ? error.message : 'Failed to revert file.',
        };
      }
    }

    // Non-Git revert: restore from snapshot directory
    try {
      await restoreSnapshotFile(resolved.normalizedRoot, resolved.normalizedFile, filePath);
      const persistence = new PersistenceManager(rootPath);
      await persistence.updateChange(filePath, 'reverted');

      return { ok: true, action: 'revert', filePath, message: 'File change reverted.' };
    } catch (error) {
      return {
        ok: false,
        action: 'revert',
        filePath,
        error: error instanceof Error ? error.message : 'Failed to revert file.',
      };
    }
  }

  async parseHunks(rootPath: string, filePath: string): Promise<DiffHunk[]> {
    const resolved = this.resolveInsideRoot(rootPath, filePath);
    if (!resolved) return [];

    const diffText =
      (await readGitDiff(resolved.normalizedRoot, filePath)) ||
      (await this.computeFilesystemDiff(
        resolved.normalizedRoot,
        resolved.normalizedFile,
        filePath
      ));
    if (!diffText) return [];

    const hunks: DiffHunk[] = parseHunkHeaders(diffText, filePath).map((h) => ({
      ...h,
      status: 'pending' as ChangeStatus,
    }));

    // Restore status from persistence
    const persistence = new PersistenceManager(rootPath);
    const state = await persistence.load();
    if (state?.hunks) {
      const fileHunks = state.hunks[filePath];
      if (fileHunks) {
        for (const hunk of hunks) {
          const saved = fileHunks[hunk.hunkIndex];
          if (saved) hunk.status = saved;
        }
      }
    }

    return hunks;
  }

  async revertHunk(
    rootPath: string,
    filePath: string,
    hunkIndex: number
  ): Promise<HunkActionResult> {
    const resolved = this.resolveInsideRoot(rootPath, filePath);
    if (!resolved) {
      return {
        ok: false,
        action: 'revert-hunk',
        filePath,
        hunkIndex,
        patchContent: '',
        error: 'File is outside the selected workspace.',
      };
    }

    try {
      const diffText = await readGitDiff(resolved.normalizedRoot, filePath);
      if (!diffText) {
        return {
          ok: false,
          action: 'revert-hunk',
          filePath,
          hunkIndex,
          patchContent: '',
          error: 'No diff found for this file.',
        };
      }

      // Parse hunks from diff and find the target hunk
      const hunks = parseHunkRanges(diffText);
      const targetHunk = hunks[hunkIndex];
      if (!targetHunk) {
        return {
          ok: false,
          action: 'revert-hunk',
          filePath,
          hunkIndex,
          patchContent: '',
          error: `Hunk ${hunkIndex} not found.`,
        };
      }

      // Read current file content
      await readFile(resolved.normalizedFile, 'utf8');

      // Build a reverse patch for just this hunk using git apply
      const reversePatch = buildReverseHunkPatch(filePath, targetHunk);

      // Apply the reverse patch
      const execFileAsync = promisify(execFile);

      const tempPatchPath = path.join(
        app.getPath('temp'),
        `hunk-revert-${randomUUID().slice(0, 8)}.patch`
      );
      await writeFile(tempPatchPath, reversePatch, 'utf8');
      try {
        await execFileAsync('git', ['-C', resolved.normalizedRoot, 'apply', tempPatchPath], {
          timeout: 10000,
          windowsHide: true,
        });
      } finally {
        rm(tempPatchPath).catch(() => {
          // Best-effort cleanup: temp file may already be gone.
          console.debug('[change-tracker] failed to remove temp patch:', tempPatchPath);
        });
      }

      // Save hunk status
      const persistence = new PersistenceManager(rootPath);
      await persistence.saveHunkStatus(filePath, hunkIndex, 'reverted');

      return {
        ok: true,
        action: 'revert-hunk',
        filePath,
        hunkIndex,
        patchContent: reversePatch,
        message: `Hunk ${hunkIndex} reverted.`,
      };
    } catch (error) {
      return {
        ok: false,
        action: 'revert-hunk',
        filePath,
        hunkIndex,
        patchContent: '',
        error: error instanceof Error ? error.message : 'Failed to revert hunk.',
      };
    }
  }

  /**
   * Accept a hunk = "keep this change, mark it reviewed". Under our review model
   * the change is already present on disk, so accept only records the decision
   * (it deliberately does NOT mutate the file — only `revertHunk` does). The
   * empty `patchContent` is therefore expected, not a stub.
   */
  async acceptHunk(
    rootPath: string,
    filePath: string,
    hunkIndex: number
  ): Promise<HunkActionResult> {
    const persistence = new PersistenceManager(rootPath);
    await persistence.saveHunkStatus(filePath, hunkIndex, 'accepted');
    return {
      ok: true,
      action: 'accept-hunk',
      filePath,
      hunkIndex,
      patchContent: '',
      message: `Hunk ${hunkIndex} kept and marked reviewed.`,
    };
  }

  async acceptAll(rootPath: string, filePaths?: string[]): Promise<BatchActionResult> {
    try {
      const allFiles = filePaths?.length
        ? filePaths
        : (await this.listChanges(rootPath)).changedFiles.map((file) => file.path);
      if (allFiles.length === 0) {
        return { ok: false, action: 'accept-all', message: 'No changes to accept.' };
      }

      const updates = allFiles.map((filePath) => ({
        filePath,
        status: 'accepted' as ChangeStatus,
      }));

      const persistence = new PersistenceManager(rootPath);
      await persistence.batchUpdate(updates);

      return {
        ok: true,
        action: 'accept-all',
        message: `Accepted ${updates.length} changes.`,
        processed: updates.length,
        failed: 0,
      };
    } catch (error) {
      return {
        ok: false,
        action: 'accept-all',
        error: error instanceof Error ? error.message : 'Failed to accept all changes.',
      };
    }
  }

  async revertAll(rootPath: string, filePaths?: string[]): Promise<BatchActionResult> {
    try {
      const allFiles = filePaths || (await this.getChangedFiles(rootPath));
      let processed = 0;
      let failed = 0;
      const errors: string[] = [];

      for (const filePath of allFiles) {
        const result = await this.revertFile(rootPath, filePath);
        if (result.ok) {
          processed++;
        } else {
          failed++;
          errors.push(`${filePath}: ${result.error}`);
        }
      }

      return {
        ok: failed === 0,
        action: 'revert-all',
        message: `Reverted ${processed} changes${failed > 0 ? `, ${failed} failed` : ''}.`,
        processed,
        failed,
        errors: failed > 0 ? errors : undefined,
      };
    } catch (error) {
      return {
        ok: false,
        action: 'revert-all',
        error: error instanceof Error ? error.message : 'Failed to revert changes.',
      };
    }
  }

  // ── git staging (git backend only) ──────────────────────────────

  async stageFile(rootPath: string, filePath: string): Promise<FileChangeActionResult> {
    const resolved = this.resolveInsideRoot(rootPath, filePath);
    if (!resolved) {
      return {
        ok: false,
        action: 'stage',
        filePath,
        error: 'File is outside the selected workspace.',
      };
    }
    try {
      await stageGitFile(resolved.normalizedRoot, filePath);
      return { ok: true, action: 'stage', filePath, message: 'File staged.' };
    } catch (error) {
      return {
        ok: false,
        action: 'stage',
        filePath,
        error: error instanceof Error ? error.message : 'Failed to stage file.',
      };
    }
  }

  async unstageFile(rootPath: string, filePath: string): Promise<FileChangeActionResult> {
    const resolved = this.resolveInsideRoot(rootPath, filePath);
    if (!resolved) {
      return {
        ok: false,
        action: 'unstage',
        filePath,
        error: 'File is outside the selected workspace.',
      };
    }
    try {
      await unstageGitFile(resolved.normalizedRoot, filePath);
      return { ok: true, action: 'unstage', filePath, message: 'File unstaged.' };
    } catch (error) {
      return {
        ok: false,
        action: 'unstage',
        filePath,
        error: error instanceof Error ? error.message : 'Failed to unstage file.',
      };
    }
  }

  async getFileStageState(rootPath: string, filePath: string): Promise<FileStageState | null> {
    const resolved = this.resolveInsideRoot(rootPath, filePath);
    if (!resolved) return null;
    const state = await readGitStageState(resolved.normalizedRoot, filePath);
    if (!state) return null;
    return { filePath, ...state };
  }

  // ── review comments (user comments + AI findings share one timeline) ──

  async addComment(
    rootPath: string,
    comment: {
      filePath: string;
      text: string;
      hunkIndex?: number;
      line?: number;
      author?: 'user' | 'ai';
    }
  ): Promise<{ ok: boolean; comment?: ChangeComment; error?: string }> {
    try {
      const persistence = new PersistenceManager(rootPath);
      const stored = await persistence.addComment({
        filePath: comment.filePath,
        text: comment.text,
        hunkIndex: comment.hunkIndex,
        line: comment.line,
        author: comment.author ?? 'user',
      });
      return { ok: true, comment: stored };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to add comment.',
      };
    }
  }

  async listComments(rootPath: string, filePath?: string): Promise<ChangeComment[]> {
    const persistence = new PersistenceManager(rootPath);
    return persistence.listComments(filePath);
  }

  async resolveComment(
    rootPath: string,
    commentId: string,
    resolved: boolean
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const persistence = new PersistenceManager(rootPath);
      const ok = await persistence.setCommentResolved(commentId, resolved);
      return ok ? { ok: true } : { ok: false, error: 'Comment not found.' };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to update comment.',
      };
    }
  }

  async deleteComment(
    rootPath: string,
    commentId: string
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const persistence = new PersistenceManager(rootPath);
      const ok = await persistence.deleteComment(commentId);
      return ok ? { ok: true } : { ok: false, error: 'Comment not found.' };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to delete comment.',
      };
    }
  }

  async getChangesState(rootPath: string): Promise<ChangesState | null> {
    const persistence = new PersistenceManager(rootPath);
    return persistence.load();
  }

  /** Per-file review decisions, for stamping onto run-event diff summaries. */
  async getReviewStatuses(rootPath: string): Promise<Record<string, ChangeStatus>> {
    const persistence = new PersistenceManager(rootPath);
    const state = await persistence.load();
    if (!state) return {};
    const result: Record<string, ChangeStatus> = {};
    for (const [filePath, change] of Object.entries(state.changes)) {
      result[filePath] = change.status;
    }
    return result;
  }

  async getChangeHistory(
    rootPath: string
  ): Promise<Array<{ timestamp: string; summary: string; fileCount: number }>> {
    const persistence = new PersistenceManager(rootPath);
    const state = await persistence.load();
    if (!state) return [];

    const groups = new Map<string, { files: string[]; statuses: string[] }>();
    for (const [filePath, change] of Object.entries(state.changes)) {
      const key = change.timestamp;
      const group = groups.get(key) ?? { files: [], statuses: [] };
      group.files.push(filePath);
      group.statuses.push(change.status);
      groups.set(key, group);
    }

    const entries: Array<{ timestamp: string; summary: string; fileCount: number }> = [];
    for (const [timestamp, group] of groups) {
      const statusCounts = group.statuses.reduce<Record<string, number>>((acc, status) => {
        acc[status] = (acc[status] ?? 0) + 1;
        return acc;
      }, {});
      const summaryParts = Object.entries(statusCounts)
        .map(([status, count]) => `${count} ${status}`)
        .join(', ');
      entries.push({
        timestamp,
        summary: `${group.files.length} file(s): ${summaryParts}`,
        fileCount: group.files.length,
      });
    }

    return entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  // ── private helpers ──────────────────────────────────────────────

  private resolveInsideRoot(
    rootPath: string,
    filePath: string
  ): { normalizedRoot: string; normalizedFile: string } | undefined {
    const normalizedRoot = path.resolve(rootPath);
    const normalizedFile = path.resolve(normalizedRoot, filePath);
    const relative = path.relative(normalizedRoot, normalizedFile);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
    return { normalizedRoot, normalizedFile };
  }

  private async getChangedFiles(rootPath: string): Promise<string[]> {
    const result = await this.listChanges(rootPath);
    return result.changedFiles.map((file) => file.path);
  }
}

export const changeTrackerService = new ChangeTrackerService();
