import type { IpcRenderer } from 'electron';
import type { OriaCoreWorktreePruneResult } from '../modules/worktree/oria-core-ipc';
import type { WorktreeTaskResult } from '../modules/worktree/task-coordinator';
import type {
  OriaCoreWorktreeDeleteRequest,
  OriaCoreWorktreeTaskResult,
} from '../modules/worktree/oria-core-task-coordinator';
import type { OriaCoreProjectRef } from '../modules/oria-engine/service-types';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createWorktreeApi(ipcRenderer: IpcRenderer) {
  return {
    beginCreate: (request: { projectId: string; baseRef: string; branchName: string }) =>
      ipcRenderer.invoke(ch('worktree-task:begin-create'), request) as Promise<WorktreeTaskResult>,
    finalizeCreate: (request: { creationId: string; sessionId: string }) =>
      ipcRenderer.invoke(
        ch('worktree-task:finalize-create'),
        request
      ) as Promise<WorktreeTaskResult>,
    abortCreate: (creationId: string) =>
      ipcRenderer.invoke(
        ch('worktree-task:abort-create'),
        creationId
      ) as Promise<WorktreeTaskResult>,
    deleteTask: (sessionId: string) =>
      ipcRenderer.invoke(ch('worktree-task:delete'), sessionId) as Promise<WorktreeTaskResult>,
    retryTaskRecordCleanup: (sessionId: string) =>
      ipcRenderer.invoke(
        ch('worktree-task:retry-cleanup'),
        sessionId
      ) as Promise<WorktreeTaskResult>,
    reconcileTasks: () =>
      ipcRenderer.invoke(ch('worktree-task:reconcile')) as Promise<WorktreeTaskResult>,
    oriaCore: {
      create: (project: OriaCoreProjectRef & { skillCreationMode?: 'auto' | 'curated' }) =>
        ipcRenderer.invoke(
          ch('oria-core-worktree:create'),
          project
        ) as Promise<OriaCoreWorktreeTaskResult>,
      delete: (request: Omit<OriaCoreWorktreeDeleteRequest, 'ownerId'>) =>
        ipcRenderer.invoke(
          ch('oria-core-worktree:delete'),
          request
        ) as Promise<OriaCoreWorktreeTaskResult>,
      retryCleanup: (request: Omit<OriaCoreWorktreeDeleteRequest, 'ownerId'>) =>
        ipcRenderer.invoke(
          ch('oria-core-worktree:retry-cleanup'),
          request
        ) as Promise<OriaCoreWorktreeTaskResult>,
      reconcile: () =>
        ipcRenderer.invoke(
          ch('oria-core-worktree:reconcile')
        ) as Promise<OriaCoreWorktreeTaskResult>,
      merge: (request: { sessionId: string; bindingId: string }) =>
        ipcRenderer.invoke(ch('oria-core-worktree:merge'), request) as Promise<{
          ok: boolean;
          error?: string;
        }>,
      listAll: () =>
        ipcRenderer.invoke(ch('oria-core-worktree:list-all')) as Promise<{
          ok: boolean;
          error?: string;
          bindings?: Array<{
            id: string;
            repoRoot: string;
            worktreeRoot: string;
            branch: string;
            state: string;
            createdAt: string;
            updatedAt: string;
          }>;
        }>,
      prune: (request: { sessionId: string }): Promise<OriaCoreWorktreePruneResult> =>
        ipcRenderer.invoke(ch('oria-core-worktree:prune'), request),
    },
  };
}
