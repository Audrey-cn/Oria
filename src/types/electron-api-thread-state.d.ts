interface PublicThreadComposerState {
  threadId: string;
  draft: string;
  attachmentPaths: string[];
  kernelId?: string;
  revision: number;
  updatedAt: string;
}

interface PublicQueuedThreadTurn {
  id: string;
  threadId: string;
  position: number;
  content: string;
  attachmentPaths: string[];
  kernelId?: string;
  status: 'queued' | 'dispatching';
  createdAt: string;
  updatedAt: string;
}

interface PublicDurableThreadState {
  threadId: string;
  pinned: boolean;
  composer: PublicThreadComposerState;
  queue: PublicQueuedThreadTurn[];
}

declare global {
  interface ElectronAPI {
    threadState?: {
      get: (threadId: string) => Promise<PublicDurableThreadState>;
      setPinned: (threadId: string, pinned: boolean) => Promise<{ ok: true }>;
      putDraft: (input: {
        threadId: string;
        draft: string;
        attachmentPaths: string[];
        kernelId?: string;
        expectedRevision: number;
      }) => Promise<PublicThreadComposerState>;
      enqueue: (input: {
        id: string;
        threadId: string;
        content: string;
        attachmentPaths: string[];
        kernelId?: string;
      }) => Promise<PublicQueuedThreadTurn>;
      move: (threadId: string, turnId: string, direction: 'up' | 'down') => Promise<{ ok: true }>;
      remove: (threadId: string, turnId: string) => Promise<{ ok: true }>;
      claim: (threadId: string) => Promise<PublicQueuedThreadTurn | null>;
      release: (threadId: string, turnId: string) => Promise<{ ok: true }>;
      ack: (threadId: string, turnId: string) => Promise<{ ok: true }>;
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
      }) => Promise<{ ok: true }>;
    };
  }
}

export {};
