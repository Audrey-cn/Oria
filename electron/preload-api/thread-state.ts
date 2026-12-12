import type { IpcRenderer } from 'electron';
import type {
  DurableThreadState,
  QueuedThreadTurn,
  ThreadComposerState,
} from '../modules/thread-state/service';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createThreadStateApi(ipcRenderer: IpcRenderer) {
  return {
    get: (threadId: string) =>
      ipcRenderer.invoke(ch('thread-state:get'), { threadId }) as Promise<DurableThreadState>,
    setPinned: (threadId: string, pinned: boolean) =>
      ipcRenderer.invoke(ch('thread-state:set-pinned'), { threadId, pinned }) as Promise<{
        ok: true;
      }>,
    putDraft: (input: {
      threadId: string;
      draft: string;
      attachmentPaths: string[];
      kernelId?: string;
      expectedRevision: number;
    }) => ipcRenderer.invoke(ch('thread-state:put-draft'), input) as Promise<ThreadComposerState>,
    enqueue: (input: {
      id: string;
      threadId: string;
      content: string;
      attachmentPaths: string[];
      kernelId?: string;
    }) => ipcRenderer.invoke(ch('thread-state:enqueue'), input) as Promise<QueuedThreadTurn>,
    move: (threadId: string, turnId: string, direction: 'up' | 'down') =>
      ipcRenderer.invoke(ch('thread-state:move'), { threadId, turnId, direction }) as Promise<{
        ok: true;
      }>,
    remove: (threadId: string, turnId: string) =>
      ipcRenderer.invoke(ch('thread-state:remove'), { threadId, turnId }) as Promise<{ ok: true }>,
    claim: (threadId: string) =>
      ipcRenderer.invoke(ch('thread-state:claim'), {
        threadId,
      }) as Promise<QueuedThreadTurn | null>,
    release: (threadId: string, turnId: string) =>
      ipcRenderer.invoke(ch('thread-state:release'), { threadId, turnId }) as Promise<{ ok: true }>,
    ack: (threadId: string, turnId: string) =>
      ipcRenderer.invoke(ch('thread-state:ack'), { threadId, turnId }) as Promise<{ ok: true }>,
    importLegacy: (input: {
      pinnedSessionIds: string[];
      queues: Array<{
        threadId: string;
        turns: Array<{
          id: string;
          content: string;
          attachmentPaths?: string[];
          kernelId?: string;
        }>;
      }>;
    }) => ipcRenderer.invoke(ch('thread-state:import-legacy'), input) as Promise<{ ok: true }>,
  };
}
