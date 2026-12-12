import { app, ipcMain } from 'electron';
import { INVOKE_CHANNELS } from '../../shared/ipc-channels';
import { z } from 'zod';
import { changeTrackerService } from './service';
import { setChangeTrackerMetadataDir } from './persistence';
import {
  createCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
  deleteCheckpoint,
} from './checkpoint-manager';
import {
  SessionWorkspaceAccessError,
  withAuthorizedSessionWorkspace,
  type SessionWorkspaceIpcEvent,
} from './ipc-workspace';

type InvokeChannelName = keyof typeof INVOKE_CHANNELS;

const id = z.string().trim().min(1).max(128);
const filePath = z.string().trim().min(1).max(4_096);
const baseSchema = z.object({ sessionId: id }).strict();
const fileSchema = z.object({ sessionId: id, filePath }).strict();
const batchSchema = z
  .object({ sessionId: id, filePaths: z.array(filePath).max(10_000).optional() })
  .strict();
const hunkSchema = z
  .object({ sessionId: id, filePath, hunkIndex: z.number().int().nonnegative() })
  .strict();
const addCommentSchema = z
  .object({
    sessionId: id,
    filePath,
    text: z.string().trim().min(1).max(20_000),
    hunkIndex: z.number().int().nonnegative().optional(),
    line: z.number().int().positive().optional(),
    author: z.enum(['user', 'ai']).optional(),
  })
  .strict();
const listCommentsSchema = z.object({ sessionId: id, filePath: filePath.optional() }).strict();
const resolveCommentSchema = z
  .object({ sessionId: id, commentId: id, resolved: z.boolean() })
  .strict();
const deleteCommentSchema = z.object({ sessionId: id, commentId: id }).strict();
const checkpointCreateSchema = z
  .object({ sessionId: id, name: z.string().trim().min(1).max(200) })
  .strict();
const checkpointItemSchema = z.object({ sessionId: id, id }).strict();
const checkpointRestoreSchema = z
  .object({ sessionId: id, id, deleteAdded: z.boolean().optional() })
  .strict();

function requestFailure(
  code:
    | 'change_tracker_access_denied'
    | 'change_tracker_invalid_request'
    | 'change_tracker_operation_failed',
  error: unknown
) {
  return {
    ok: false as const,
    code,
    error: error instanceof Error ? error.message : String(error),
  };
}

function registerAuthorized<TSchema extends z.ZodTypeAny>(
  channel: string,
  schema: TSchema,
  operation: (workspaceRoot: string, request: z.infer<TSchema>) => Promise<unknown>
): void {
  ipcMain.handle(channel, async (event: SessionWorkspaceIpcEvent, request: unknown) => {
    const parsed = schema.safeParse(request);
    if (!parsed.success) {
      return requestFailure(
        'change_tracker_invalid_request',
        new Error('Invalid change tracker request.')
      );
    }
    try {
      const data = parsed.data as z.infer<TSchema> & { sessionId: string };
      return await withAuthorizedSessionWorkspace(event, data.sessionId, (workspaceRoot) =>
        operation(workspaceRoot, data)
      );
    } catch (error) {
      return requestFailure(
        error instanceof SessionWorkspaceAccessError
          ? 'change_tracker_access_denied'
          : 'change_tracker_operation_failed',
        error
      );
    }
  });
}

export function registerChangeTrackerIpc(): void {
  try {
    setChangeTrackerMetadataDir(app.getPath('userData'));
  } catch {
    setChangeTrackerMetadataDir(null);
  }

  registerAuthorized(
    'change-tracker:file-diff' satisfies InvokeChannelName,
    fileSchema,
    (root, request) => changeTrackerService.getFileDiff(root, request.filePath)
  );
  registerAuthorized(
    'change-tracker:open-file' satisfies InvokeChannelName,
    fileSchema,
    (root, request) => changeTrackerService.openFile(root, request.filePath)
  );
  registerAuthorized(
    'change-tracker:accept-file' satisfies InvokeChannelName,
    fileSchema,
    (root, request) => changeTrackerService.acceptFile(root, request.filePath)
  );
  registerAuthorized(
    'change-tracker:revert-file' satisfies InvokeChannelName,
    fileSchema,
    (root, request) => changeTrackerService.revertFile(root, request.filePath)
  );
  registerAuthorized(
    'change-tracker:accept-all' satisfies InvokeChannelName,
    batchSchema,
    (root, request) => changeTrackerService.acceptAll(root, request.filePaths)
  );
  registerAuthorized(
    'change-tracker:revert-all' satisfies InvokeChannelName,
    batchSchema,
    (root, request) => changeTrackerService.revertAll(root, request.filePaths)
  );
  registerAuthorized(
    'change-tracker:get-state' satisfies InvokeChannelName,
    baseSchema,
    async (root) => ({
      ok: true,
      state: await changeTrackerService.getChangesState(root),
    })
  );
  registerAuthorized(
    'change-tracker:get-history' satisfies InvokeChannelName,
    baseSchema,
    async (root) => ({
      ok: true,
      history: await changeTrackerService.getChangeHistory(root),
    })
  );
  registerAuthorized(
    'change-tracker:parse-hunks' satisfies InvokeChannelName,
    fileSchema,
    (root, request) => changeTrackerService.parseHunks(root, request.filePath)
  );
  registerAuthorized(
    'change-tracker:accept-hunk' satisfies InvokeChannelName,
    hunkSchema,
    (root, request) => changeTrackerService.acceptHunk(root, request.filePath, request.hunkIndex)
  );
  registerAuthorized(
    'change-tracker:revert-hunk' satisfies InvokeChannelName,
    hunkSchema,
    (root, request) => changeTrackerService.revertHunk(root, request.filePath, request.hunkIndex)
  );
  registerAuthorized(
    'change-tracker:stage-file' satisfies InvokeChannelName,
    fileSchema,
    (root, request) => changeTrackerService.stageFile(root, request.filePath)
  );
  registerAuthorized(
    'change-tracker:unstage-file' satisfies InvokeChannelName,
    fileSchema,
    (root, request) => changeTrackerService.unstageFile(root, request.filePath)
  );
  registerAuthorized(
    'change-tracker:stage-state' satisfies InvokeChannelName,
    fileSchema,
    (root, request) => changeTrackerService.getFileStageState(root, request.filePath)
  );
  registerAuthorized(
    'change-tracker:add-comment' satisfies InvokeChannelName,
    addCommentSchema,
    (root, request) => changeTrackerService.addComment(root, request)
  );
  registerAuthorized(
    'change-tracker:list-comments' satisfies InvokeChannelName,
    listCommentsSchema,
    async (root, request) => ({
      ok: true,
      comments: await changeTrackerService.listComments(root, request.filePath),
    })
  );
  registerAuthorized(
    'change-tracker:resolve-comment' satisfies InvokeChannelName,
    resolveCommentSchema,
    (root, request) =>
      changeTrackerService.resolveComment(root, request.commentId, request.resolved)
  );
  registerAuthorized(
    'change-tracker:delete-comment' satisfies InvokeChannelName,
    deleteCommentSchema,
    (root, request) => changeTrackerService.deleteComment(root, request.commentId)
  );

  registerAuthorized(
    'checkpoint:create' satisfies InvokeChannelName,
    checkpointCreateSchema,
    async (root, request) => ({
      ok: true,
      checkpoint: await createCheckpoint(root, request.name),
    })
  );
  registerAuthorized('checkpoint:list' satisfies InvokeChannelName, baseSchema, async (root) => ({
    ok: true,
    checkpoints: await listCheckpoints(root),
  }));
  registerAuthorized(
    'checkpoint:restore' satisfies InvokeChannelName,
    checkpointRestoreSchema,
    async (root, request) => ({
      ok: true,
      result: await restoreCheckpoint(root, request.id, { deleteAdded: request.deleteAdded }),
    })
  );
  registerAuthorized(
    'checkpoint:delete' satisfies InvokeChannelName,
    checkpointItemSchema,
    async (root, request) => ({
      ok: await deleteCheckpoint(root, request.id),
    })
  );
}
