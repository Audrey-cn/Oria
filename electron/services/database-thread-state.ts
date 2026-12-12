import type { DatabaseHelperContext } from './database-helpers';
import type { ThreadComposerStateDB, ThreadTurnQueueDB } from './database-types';

function requireThread(ctx: DatabaseHelperContext, threadId: string): void {
  const exists =
    ctx.backend === 'file'
      ? ctx.fileBackend.sessions.has(threadId)
      : Boolean(ctx.sqlite().prepare('SELECT 1 FROM sessions WHERE id = ?').get(threadId));
  if (!exists) throw new Error('Thread was not found.');
}

export async function setThreadPinned(
  ctx: DatabaseHelperContext,
  threadId: string,
  pinned: boolean
): Promise<void> {
  await ctx.ensureReady();
  requireThread(ctx, threadId);
  if (ctx.backend === 'file') {
    const session = ctx.fileBackend.sessions.get(threadId)!;
    ctx.fileBackend.sessions.set(threadId, {
      ...session,
      pinned: pinned ? 1 : 0,
      updated_at: new Date().toISOString(),
    });
    ctx.persistFileBackend();
    return;
  }
  ctx
    .sqlite()
    .prepare('UPDATE sessions SET pinned = ?, updated_at = ? WHERE id = ?')
    .run(pinned ? 1 : 0, new Date().toISOString(), threadId);
}

export async function getThreadComposerState(
  ctx: DatabaseHelperContext,
  threadId: string
): Promise<ThreadComposerStateDB | undefined> {
  await ctx.ensureReady();
  requireThread(ctx, threadId);
  if (ctx.backend === 'file') return ctx.fileBackend.threadComposerStates.get(threadId);
  return ctx
    .sqlite()
    .prepare('SELECT * FROM thread_composer_state WHERE thread_id = ?')
    .get(threadId) as ThreadComposerStateDB | undefined;
}

export async function putThreadComposerState(
  ctx: DatabaseHelperContext,
  input: Omit<ThreadComposerStateDB, 'revision' | 'updated_at'> & { expectedRevision: number }
): Promise<ThreadComposerStateDB> {
  await ctx.ensureReady();
  requireThread(ctx, input.thread_id);
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    const existing = ctx.fileBackend.threadComposerStates.get(input.thread_id);
    if ((existing?.revision ?? 0) !== input.expectedRevision) {
      throw new Error('Thread state revision conflict.');
    }
    const next: ThreadComposerStateDB = {
      thread_id: input.thread_id,
      draft_text: input.draft_text,
      attachment_paths_json: input.attachment_paths_json,
      kernel_id: input.kernel_id ?? null,
      revision: input.expectedRevision + 1,
      updated_at: now,
    };
    ctx.fileBackend.threadComposerStates.set(input.thread_id, next);
    ctx.persistFileBackend();
    return next;
  }

  const db = ctx.sqlite();
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare('SELECT revision FROM thread_composer_state WHERE thread_id = ?')
      .get(input.thread_id) as { revision: number } | undefined;
    if ((existing?.revision ?? 0) !== input.expectedRevision) {
      throw new Error('Thread state revision conflict.');
    }
    const revision = input.expectedRevision + 1;
    db.prepare(
      `
      INSERT INTO thread_composer_state (
        thread_id, draft_text, attachment_paths_json, kernel_id, revision, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET
        draft_text = excluded.draft_text,
        attachment_paths_json = excluded.attachment_paths_json,
        kernel_id = excluded.kernel_id,
        revision = excluded.revision,
        updated_at = excluded.updated_at
    `
    ).run(
      input.thread_id,
      input.draft_text,
      input.attachment_paths_json,
      input.kernel_id ?? null,
      revision,
      now
    );
    const result = db
      .prepare('SELECT * FROM thread_composer_state WHERE thread_id = ?')
      .get(input.thread_id) as ThreadComposerStateDB;
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function listThreadTurnQueue(
  ctx: DatabaseHelperContext,
  threadId: string
): Promise<ThreadTurnQueueDB[]> {
  await ctx.ensureReady();
  requireThread(ctx, threadId);
  if (ctx.backend === 'file') {
    return Array.from(ctx.fileBackend.threadTurnQueue.values())
      .filter((turn) => turn.thread_id === threadId)
      .sort((a, b) => a.position - b.position);
  }
  return ctx
    .sqlite()
    .prepare('SELECT * FROM thread_turn_queue WHERE thread_id = ? ORDER BY position ASC')
    .all(threadId) as ThreadTurnQueueDB[];
}

export async function enqueueThreadTurn(
  ctx: DatabaseHelperContext,
  input: Omit<ThreadTurnQueueDB, 'position' | 'status' | 'created_at' | 'updated_at'>
): Promise<ThreadTurnQueueDB> {
  await ctx.ensureReady();
  requireThread(ctx, input.thread_id);
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    if (ctx.fileBackend.threadTurnQueue.has(input.id)) {
      throw new Error(`Queued turn already exists: ${input.id}`);
    }
    const position = Array.from(ctx.fileBackend.threadTurnQueue.values()).filter(
      (turn) => turn.thread_id === input.thread_id
    ).length;
    const row: ThreadTurnQueueDB = {
      ...input,
      position,
      status: 'queued',
      created_at: now,
      updated_at: now,
    };
    ctx.fileBackend.threadTurnQueue.set(row.id, row);
    ctx.persistFileBackend();
    return row;
  }
  const db = ctx.sqlite();
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db
      .prepare(
        'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM thread_turn_queue WHERE thread_id = ?'
      )
      .get(input.thread_id) as { position: number };
    const result: ThreadTurnQueueDB = {
      ...input,
      position: row.position,
      status: 'queued',
      created_at: now,
      updated_at: now,
    };
    db.prepare(
      `
      INSERT INTO thread_turn_queue (
        id, thread_id, position, content, attachment_paths_json, kernel_id,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
    ).run(
      result.id,
      result.thread_id,
      result.position,
      result.content,
      result.attachment_paths_json,
      result.kernel_id ?? null,
      result.status,
      result.created_at,
      result.updated_at
    );
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function moveThreadTurn(
  ctx: DatabaseHelperContext,
  threadId: string,
  turnId: string,
  direction: 'up' | 'down'
): Promise<void> {
  const queue = await listThreadTurnQueue(ctx, threadId);
  const index = queue.findIndex((turn) => turn.id === turnId);
  if (index < 0) throw new Error('Queued turn was not found.');
  if (queue[index].status !== 'queued') throw new Error('Dispatching turns cannot be moved.');
  const otherIndex = direction === 'up' ? index - 1 : index + 1;
  if (otherIndex < 0 || otherIndex >= queue.length) return;
  if (queue[otherIndex].status !== 'queued') return;
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    const current = queue[index];
    const other = queue[otherIndex];
    ctx.fileBackend.threadTurnQueue.set(current.id, {
      ...current,
      position: other.position,
      updated_at: now,
    });
    ctx.fileBackend.threadTurnQueue.set(other.id, {
      ...other,
      position: current.position,
      updated_at: now,
    });
    ctx.persistFileBackend();
    return;
  }
  const db = ctx.sqlite();
  const current = queue[index];
  const other = queue[otherIndex];
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE thread_turn_queue SET position = -1, updated_at = ? WHERE id = ?').run(
      now,
      current.id
    );
    db.prepare('UPDATE thread_turn_queue SET position = ?, updated_at = ? WHERE id = ?').run(
      current.position,
      now,
      other.id
    );
    db.prepare('UPDATE thread_turn_queue SET position = ?, updated_at = ? WHERE id = ?').run(
      other.position,
      now,
      current.id
    );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function compactQueue(ctx: DatabaseHelperContext, threadId: string): Promise<void> {
  const queue = await listThreadTurnQueue(ctx, threadId);
  if (ctx.backend === 'file') {
    queue.forEach((turn, position) => {
      ctx.fileBackend.threadTurnQueue.set(turn.id, { ...turn, position });
    });
    return;
  }
  const stmt = ctx.sqlite().prepare('UPDATE thread_turn_queue SET position = ? WHERE id = ?');
  queue.forEach((turn, position) => stmt.run(position, turn.id));
}

export async function removeThreadTurn(
  ctx: DatabaseHelperContext,
  threadId: string,
  turnId: string
): Promise<void> {
  const queue = await listThreadTurnQueue(ctx, threadId);
  const turn = queue.find((candidate) => candidate.id === turnId);
  if (!turn) throw new Error('Queued turn was not found.');
  if (turn.status !== 'queued') throw new Error('Dispatching turns cannot be removed.');
  if (ctx.backend === 'file') {
    ctx.fileBackend.threadTurnQueue.delete(turnId);
    await compactQueue(ctx, threadId);
    ctx.persistFileBackend();
    return;
  }
  const db = ctx.sqlite();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM thread_turn_queue WHERE id = ? AND thread_id = ?').run(
      turnId,
      threadId
    );
    db.prepare(
      'UPDATE thread_turn_queue SET position = position - 1 WHERE thread_id = ? AND position > ?'
    ).run(threadId, turn.position);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function claimNextThreadTurn(
  ctx: DatabaseHelperContext,
  threadId: string
): Promise<ThreadTurnQueueDB | null> {
  await ctx.ensureReady();
  requireThread(ctx, threadId);
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    const queue = await listThreadTurnQueue(ctx, threadId);
    if (queue.some((turn) => turn.status === 'dispatching')) return null;
    const head = queue.find((turn) => turn.status === 'queued');
    if (!head) return null;
    const claimed = { ...head, status: 'dispatching' as const, updated_at: now };
    ctx.fileBackend.threadTurnQueue.set(head.id, claimed);
    ctx.persistFileBackend();
    return claimed;
  }
  const db = ctx.sqlite();
  db.exec('BEGIN IMMEDIATE');
  try {
    const dispatching = db
      .prepare("SELECT 1 FROM thread_turn_queue WHERE thread_id = ? AND status = 'dispatching'")
      .get(threadId);
    if (dispatching) {
      db.exec('COMMIT');
      return null;
    }
    const head = db
      .prepare(
        "SELECT * FROM thread_turn_queue WHERE thread_id = ? AND status = 'queued' ORDER BY position ASC LIMIT 1"
      )
      .get(threadId) as ThreadTurnQueueDB | undefined;
    if (!head) {
      db.exec('COMMIT');
      return null;
    }
    db.prepare(
      "UPDATE thread_turn_queue SET status = 'dispatching', updated_at = ? WHERE id = ?"
    ).run(now, head.id);
    db.exec('COMMIT');
    return { ...head, status: 'dispatching', updated_at: now };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function releaseThreadTurnClaim(
  ctx: DatabaseHelperContext,
  threadId: string,
  turnId: string
): Promise<void> {
  const queue = await listThreadTurnQueue(ctx, threadId);
  const turn = queue.find((candidate) => candidate.id === turnId);
  if (!turn || turn.status !== 'dispatching') throw new Error('Dispatching turn was not found.');
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    ctx.fileBackend.threadTurnQueue.set(turnId, { ...turn, status: 'queued', updated_at: now });
    ctx.persistFileBackend();
    return;
  }
  ctx
    .sqlite()
    .prepare(
      "UPDATE thread_turn_queue SET status = 'queued', updated_at = ? WHERE id = ? AND thread_id = ?"
    )
    .run(now, turnId, threadId);
}

export async function acknowledgeThreadTurnClaim(
  ctx: DatabaseHelperContext,
  threadId: string,
  turnId: string
): Promise<void> {
  const queue = await listThreadTurnQueue(ctx, threadId);
  const turn = queue.find((candidate) => candidate.id === turnId);
  if (!turn || turn.status !== 'dispatching') throw new Error('Dispatching turn was not found.');
  if (ctx.backend === 'file') {
    ctx.fileBackend.threadTurnQueue.delete(turnId);
    await compactQueue(ctx, threadId);
    ctx.persistFileBackend();
    return;
  }
  const db = ctx.sqlite();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM thread_turn_queue WHERE id = ? AND thread_id = ?').run(
      turnId,
      threadId
    );
    db.prepare(
      'UPDATE thread_turn_queue SET position = position - 1 WHERE thread_id = ? AND position > ?'
    ).run(threadId, turn.position);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function recoverDispatchingThreadTurns(ctx: DatabaseHelperContext): Promise<number> {
  await ctx.ensureReady();
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    let count = 0;
    for (const [id, turn] of ctx.fileBackend.threadTurnQueue) {
      if (turn.status !== 'dispatching') continue;
      ctx.fileBackend.threadTurnQueue.set(id, { ...turn, status: 'queued', updated_at: now });
      count += 1;
    }
    if (count > 0) ctx.persistFileBackend();
    return count;
  }
  const result = ctx
    .sqlite()
    .prepare(
      "UPDATE thread_turn_queue SET status = 'queued', updated_at = ? WHERE status = 'dispatching'"
    )
    .run(now) as { changes?: number };
  return result.changes ?? 0;
}
