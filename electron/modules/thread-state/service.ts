import { databaseService, type DatabaseService } from '../../services/database';
import type { ThreadComposerStateDB, ThreadTurnQueueDB } from '../../services/database-types';

export interface ThreadComposerState {
  threadId: string;
  draft: string;
  attachmentPaths: string[];
  kernelId?: string;
  revision: number;
  updatedAt: string;
}

export interface QueuedThreadTurn {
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

export interface DurableThreadState {
  threadId: string;
  pinned: boolean;
  composer: ThreadComposerState;
  queue: QueuedThreadTurn[];
}

function parseAttachmentPaths(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

function composerFromRow(threadId: string, row?: ThreadComposerStateDB): ThreadComposerState {
  return {
    threadId,
    draft: row?.draft_text ?? '',
    attachmentPaths: parseAttachmentPaths(row?.attachment_paths_json ?? '[]'),
    ...(row?.kernel_id ? { kernelId: row.kernel_id } : {}),
    revision: row?.revision ?? 0,
    updatedAt: row?.updated_at ?? '',
  };
}

function queueFromRow(row: ThreadTurnQueueDB): QueuedThreadTurn {
  return {
    id: row.id,
    threadId: row.thread_id,
    position: row.position,
    content: row.content,
    attachmentPaths: parseAttachmentPaths(row.attachment_paths_json),
    ...(row.kernel_id ? { kernelId: row.kernel_id } : {}),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ThreadStateService {
  constructor(private readonly database: DatabaseService = databaseService) {}

  async getThreadState(threadId: string): Promise<DurableThreadState> {
    const session = await this.database.getSessionById(threadId);
    if (!session) throw new Error('Thread was not found.');
    const [composer, queue] = await Promise.all([
      this.database.getThreadComposerState(threadId),
      this.database.listThreadTurnQueue(threadId),
    ]);
    return {
      threadId,
      pinned: Boolean(session.pinned),
      composer: composerFromRow(threadId, composer),
      queue: queue.map(queueFromRow),
    };
  }

  async setPinned(threadId: string, pinned: boolean): Promise<void> {
    await this.database.setThreadPinned(threadId, pinned);
  }

  async putDraft(input: {
    threadId: string;
    draft: string;
    attachmentPaths: string[];
    kernelId?: string;
    expectedRevision: number;
  }): Promise<ThreadComposerState> {
    const row = await this.database.putThreadComposerState({
      thread_id: input.threadId,
      draft_text: input.draft,
      attachment_paths_json: JSON.stringify(input.attachmentPaths),
      kernel_id: input.kernelId ?? null,
      expectedRevision: input.expectedRevision,
    });
    return composerFromRow(input.threadId, row);
  }

  async enqueueTurn(input: {
    id: string;
    threadId: string;
    content: string;
    attachmentPaths: string[];
    kernelId?: string;
  }): Promise<QueuedThreadTurn> {
    return queueFromRow(
      await this.database.enqueueThreadTurn({
        id: input.id,
        thread_id: input.threadId,
        content: input.content,
        attachment_paths_json: JSON.stringify(input.attachmentPaths),
        kernel_id: input.kernelId ?? null,
      })
    );
  }

  async moveQueuedTurn(threadId: string, turnId: string, direction: 'up' | 'down'): Promise<void> {
    await this.database.moveThreadTurn(threadId, turnId, direction);
  }

  async removeQueuedTurn(threadId: string, turnId: string): Promise<void> {
    await this.database.removeThreadTurn(threadId, turnId);
  }

  async claimNextQueuedTurn(threadId: string): Promise<QueuedThreadTurn | null> {
    const row = await this.database.claimNextThreadTurn(threadId);
    return row ? queueFromRow(row) : null;
  }

  async releaseClaim(threadId: string, turnId: string): Promise<void> {
    await this.database.releaseThreadTurnClaim(threadId, turnId);
  }

  async ackClaim(threadId: string, turnId: string): Promise<void> {
    await this.database.acknowledgeThreadTurnClaim(threadId, turnId);
  }

  async recoverDispatchingTurns(): Promise<number> {
    return this.database.recoverDispatchingThreadTurns();
  }

  async importLegacy(input: {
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
  }): Promise<void> {
    for (const threadId of input.pinnedSessionIds) {
      if (await this.database.getSessionById(threadId)) await this.setPinned(threadId, true);
    }
    for (const legacyQueue of input.queues) {
      if (!(await this.database.getSessionById(legacyQueue.threadId))) continue;
      const state = await this.getThreadState(legacyQueue.threadId);
      if (state.queue.length > 0) continue;
      for (const turn of legacyQueue.turns) {
        await this.enqueueTurn({
          id: turn.id,
          threadId: legacyQueue.threadId,
          content: turn.content,
          attachmentPaths: turn.attachmentPaths ?? [],
          kernelId: turn.kernelId,
        });
      }
    }
  }
}

export const threadStateService = new ThreadStateService();
