import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { RpeAttachmentPrecheckResult } from '../../shared/rpe-workflow';

export type LocalAttachmentStatus = 'removed_by_user' | 'present' | 'missing_on_disk';

export interface LocalAttachmentInput {
  /** Workspace-relative or absolute path bound to the confirmed operation. */
  path: string;
  /** True when the user explicitly cleared or detached this attachment in the UI. */
  removedByUser?: boolean;
}

export interface LocalAttachmentPreflightResult {
  /** The path exactly as supplied, so callers can correlate with their UI state. */
  path: string;
  status: LocalAttachmentStatus;
  /** File size in bytes when status is `present`. */
  byteSize?: number;
  /** Actionable, user-safe diagnostic when status is `missing_on_disk`. */
  reason?: string;
}

/**
 * Check local attachment paths before a confirmed operation runs. Never throws
 * on stale input: removed attachments, missing files, directories, and
 * unreadable paths all become diagnostics. The Host still validates at
 * execution; this only stops the workflow from sending a path it already knows
 * is unusable.
 */
export async function preflightLocalAttachments(
  workspace: string,
  attachments: readonly LocalAttachmentInput[]
): Promise<LocalAttachmentPreflightResult[]> {
  return Promise.all(
    attachments.map(async ({ path: attachmentPath, removedByUser }) => {
      if (removedByUser) return { path: attachmentPath, status: 'removed_by_user' as const };

      const resolved = path.resolve(workspace, attachmentPath);
      try {
        const stats = await stat(resolved);
        if (stats.isFile()) {
          return { path: attachmentPath, status: 'present' as const, byteSize: stats.size };
        }
        return {
          path: attachmentPath,
          status: 'missing_on_disk' as const,
          reason: `${resolved} is not a regular file; re-attach a file path.`,
        };
      } catch (error) {
        return {
          path: attachmentPath,
          status: 'missing_on_disk' as const,
          reason: describeUnreadable(resolved, error),
        };
      }
    })
  );
}

function describeUnreadable(resolved: string, error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return `${resolved} was not found on disk; it may have been moved or deleted. Re-attach the file.`;
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return `${resolved} exists but cannot be read (permission denied). Check its permissions or choose another file.`;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return `${resolved} could not be read: ${detail}`;
}

/**
 * Renderer precheck adapter. Returns the wire union while the richer
 * per-attachment diagnostics stay available through `preflightLocalAttachments`.
 */
export async function precheckLocalAttachment(
  workspace: string,
  inputPath: string | null,
  removedInUi: boolean
): Promise<RpeAttachmentPrecheckResult> {
  if (removedInUi) return 'removed_in_ui';
  if (!inputPath) return 'ready';
  const [result] = await preflightLocalAttachments(workspace, [{ path: inputPath }]);
  return result.status === 'present' ? 'ready' : 'missing_on_disk';
}
