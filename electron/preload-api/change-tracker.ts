import type { IpcRenderer } from 'electron';
import type {
  ChangeComment,
  FileChangeActionResult,
  FileStageState,
  BatchActionResult,
  ChangesState,
} from '../modules/change-tracker/types';
import { INVOKE_CHANNELS } from '../shared/ipc-channels';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

type InvokeChannelName = keyof typeof INVOKE_CHANNELS;

const BOUNDARY_FAILURE_CODES = new Set([
  'change_tracker_access_denied',
  'change_tracker_invalid_request',
  'change_tracker_operation_failed',
]);

function unwrapBoundaryFailure<T>(result: T): T {
  if (result && typeof result === 'object') {
    const failure = result as { ok?: unknown; code?: unknown; error?: unknown };
    if (
      failure.ok === false &&
      typeof failure.code === 'string' &&
      BOUNDARY_FAILURE_CODES.has(failure.code)
    ) {
      throw new Error(
        typeof failure.error === 'string' ? failure.error : 'Change tracker request failed.'
      );
    }
  }
  return result;
}

export interface FileDiffRequest {
  sessionId: string;
  filePath: string;
}

export function createChangeTrackerApi(ipcRenderer: IpcRenderer) {
  return {
    getFileDiff: (request: FileDiffRequest) =>
      ipcRenderer
        .invoke(ch('change-tracker:file-diff') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    // Named checkpoints + rollback (Reasonix-style safety net).
    createCheckpoint: (request: { sessionId: string; name: string }) =>
      ipcRenderer
        .invoke(ch('checkpoint:create') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    listCheckpoints: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('checkpoint:list') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    restoreCheckpoint: (request: { sessionId: string; id: string; deleteAdded?: boolean }) =>
      ipcRenderer
        .invoke(ch('checkpoint:restore') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    deleteCheckpoint: (request: { sessionId: string; id: string }) =>
      ipcRenderer
        .invoke(ch('checkpoint:delete') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    openFile: (request: FileDiffRequest): Promise<FileChangeActionResult> =>
      ipcRenderer
        .invoke(ch('change-tracker:open-file') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    acceptFile: (request: FileDiffRequest): Promise<FileChangeActionResult> =>
      ipcRenderer
        .invoke(ch('change-tracker:accept-file') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    revertFile: (request: FileDiffRequest): Promise<FileChangeActionResult> =>
      ipcRenderer
        .invoke(ch('change-tracker:revert-file') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    acceptAll: (request: { sessionId: string; filePaths?: string[] }): Promise<BatchActionResult> =>
      ipcRenderer
        .invoke(ch('change-tracker:accept-all') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    revertAll: (request: { sessionId: string; filePaths?: string[] }): Promise<BatchActionResult> =>
      ipcRenderer
        .invoke(ch('change-tracker:revert-all') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    getChangesState: (request: {
      sessionId: string;
    }): Promise<{ ok: boolean; state?: ChangesState }> =>
      ipcRenderer
        .invoke(ch('change-tracker:get-state') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    getChangeHistory: (request: {
      sessionId: string;
    }): Promise<{
      ok: boolean;
      history?: Array<{ timestamp: string; summary: string; fileCount: number }>;
      error?: string;
    }> =>
      ipcRenderer
        .invoke(ch('change-tracker:get-history') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),

    parseHunks: (request: {
      sessionId: string;
      filePath: string;
    }): Promise<
      Array<{
        filePath: string;
        hunkIndex: number;
        oldStart: number;
        oldLines: number;
        newStart: number;
        newLines: number;
        header: string;
        status: 'accepted' | 'reverted' | 'pending';
      }>
    > =>
      ipcRenderer
        .invoke(ch('change-tracker:parse-hunks') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),

    acceptHunk: (request: {
      sessionId: string;
      filePath: string;
      hunkIndex: number;
    }): Promise<{
      ok: boolean;
      action: string;
      filePath: string;
      hunkIndex: number;
      patchContent: string;
      message?: string;
      error?: string;
    }> =>
      ipcRenderer
        .invoke(ch('change-tracker:accept-hunk') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),

    revertHunk: (request: {
      sessionId: string;
      filePath: string;
      hunkIndex: number;
    }): Promise<{
      ok: boolean;
      action: string;
      filePath: string;
      hunkIndex: number;
      patchContent: string;
      message?: string;
      error?: string;
    }> =>
      ipcRenderer
        .invoke(ch('change-tracker:revert-hunk') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),

    stageFile: (request: FileDiffRequest): Promise<FileChangeActionResult> =>
      ipcRenderer
        .invoke(ch('change-tracker:stage-file') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    unstageFile: (request: FileDiffRequest): Promise<FileChangeActionResult> =>
      ipcRenderer
        .invoke(ch('change-tracker:unstage-file') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    getStageState: (request: FileDiffRequest): Promise<FileStageState | null> =>
      ipcRenderer
        .invoke(ch('change-tracker:stage-state') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),

    addComment: (request: {
      sessionId: string;
      filePath: string;
      text: string;
      hunkIndex?: number;
      line?: number;
      author?: 'user' | 'ai';
    }): Promise<{ ok: boolean; comment?: ChangeComment; error?: string }> =>
      ipcRenderer
        .invoke(ch('change-tracker:add-comment') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    listComments: (request: {
      sessionId: string;
      filePath?: string;
    }): Promise<{ ok: boolean; comments: ChangeComment[]; error?: string }> =>
      ipcRenderer
        .invoke(ch('change-tracker:list-comments') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    resolveComment: (request: {
      sessionId: string;
      commentId: string;
      resolved: boolean;
    }): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer
        .invoke(ch('change-tracker:resolve-comment') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    deleteComment: (request: {
      sessionId: string;
      commentId: string;
    }): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer
        .invoke(ch('change-tracker:delete-comment') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
  };
}
