import type { ThreadStore, ThreadRecord } from '@oria/agent-core';
import { databaseService } from '../../services/database';

/**
 * ThreadStore adapter — resolves thread metadata from New CC's `sessions` table.
 * The GUI normally creates the session before a run; `ensure` backfills a
 * minimal row if it is missing so the native kernel can run standalone (e.g.
 * tests / direct invocation).
 */
export class DbThreadStore implements ThreadStore {
  async get(threadId: string): Promise<ThreadRecord | undefined> {
    const session = await databaseService.getSessionById(threadId);
    if (!session) return undefined;
    return {
      id: session.id,
      title: session.title,
      mode: session.mode,
      workspaceRoot: session.workspace_root ?? undefined,
    };
  }

  async ensure(thread: ThreadRecord): Promise<ThreadRecord> {
    const existing = await this.get(thread.id);
    if (existing) return existing;
    await databaseService.createSession({
      id: thread.id,
      title: thread.title ?? 'Native run',
      description: '',
      mode: thread.mode ?? 'agent',
      workspace_root: thread.workspaceRoot ?? null,
    });
    return (await this.get(thread.id)) ?? thread;
  }
}
