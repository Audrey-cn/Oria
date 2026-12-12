/**
 * Session and message database helpers.
 * Extracted from database.ts to keep the main file under the 600-line target.
 */

import type { DatabaseHelperContext } from './database-helpers';
import type {
  ChatMessageDB,
  ChatSessionDB,
  ContextSummaryDB,
  ToolDigestDB,
  RunEventDB,
  ThreadTodoDB,
} from './database-types';
import { normalizeLegacyMessageRows } from './message-normalization';

/** Keep the durable journal aligned with the renderer's 240-event activity window. */
export const MAX_PERSISTED_EVENTS_PER_SESSION = 240;

// ─── Session CRUD ───

export async function getAllSessions(ctx: DatabaseHelperContext): Promise<ChatSessionDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return sortSessions(
      Array.from(ctx.fileBackend.sessions.values()).filter((session) => !session.archived_at)
    );
  }
  const stmt = ctx.sqlite().prepare(`
    SELECT * FROM sessions
    WHERE archived_at IS NULL
    ORDER BY updated_at DESC
  `);
  return stmt.all() as ChatSessionDB[];
}

export async function getArchivedSessions(ctx: DatabaseHelperContext): Promise<ChatSessionDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return sortSessions(
      Array.from(ctx.fileBackend.sessions.values()).filter((session) =>
        Boolean(session.archived_at)
      ),
      'archived_at'
    );
  }
  const stmt = ctx.sqlite().prepare(`
    SELECT * FROM sessions
    WHERE archived_at IS NOT NULL
    ORDER BY archived_at DESC, updated_at DESC
  `);
  return stmt.all() as ChatSessionDB[];
}

function sortSessions(
  sessions: ChatSessionDB[],
  primaryField: 'updated_at' | 'archived_at' = 'updated_at'
): ChatSessionDB[] {
  return sessions.sort((a, b) => {
    const primaryA = primaryField === 'archived_at' ? a.archived_at || a.updated_at : a.updated_at;
    const primaryB = primaryField === 'archived_at' ? b.archived_at || b.updated_at : b.updated_at;
    return new Date(primaryB).getTime() - new Date(primaryA).getTime();
  });
}

export async function getSessionById(
  ctx: DatabaseHelperContext,
  sessionId: string
): Promise<ChatSessionDB | undefined> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return ctx.fileBackend.sessions.get(sessionId);
  }
  const stmt = ctx.sqlite().prepare('SELECT * FROM sessions WHERE id = ?');
  return stmt.get(sessionId) as ChatSessionDB | undefined;
}

export async function getSessionTreeIds(
  ctx: DatabaseHelperContext,
  sessionId: string
): Promise<string[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    const ids: string[] = [];
    const pending = [sessionId];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const current = pending.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      if (!ctx.fileBackend.sessions.has(current)) continue;
      ids.push(current);
      for (const session of ctx.fileBackend.sessions.values()) {
        if (session.parent_session_id === current) pending.push(session.id);
      }
    }
    return ids;
  }
  return (
    ctx
      .sqlite()
      .prepare(
        `WITH RECURSIVE session_tree(id) AS (
           SELECT id FROM sessions WHERE id = ?
           UNION
           SELECT sessions.id
           FROM sessions
           INNER JOIN session_tree ON sessions.parent_session_id = session_tree.id
         )
         SELECT id FROM session_tree`
      )
      .all(sessionId) as Array<{ id: string }>
  ).map((row) => row.id);
}

export async function createSession(
  ctx: DatabaseHelperContext,
  session: Omit<ChatSessionDB, 'updated_at'>
): Promise<void> {
  await ctx.ensureReady();
  const duplicate =
    ctx.backend === 'file'
      ? ctx.fileBackend.sessions.has(session.id)
      : Boolean(ctx.sqlite().prepare('SELECT 1 FROM sessions WHERE id = ?').get(session.id));
  if (duplicate) throw new Error(`Session already exists: ${session.id}`);
  const now = new Date().toISOString();
  const sessionKind =
    session.session_kind ?? (session.id.startsWith('subagent-') ? 'subagent' : 'root');
  const worktreeBindingId =
    sessionKind === 'subagent' ? null : session.worktree_binding_id?.trim() || null;
  if (ctx.backend === 'file') {
    if (worktreeBindingId) {
      const owner = Array.from(ctx.fileBackend.sessions.values()).find(
        (candidate) =>
          candidate.worktree_binding_id === worktreeBindingId && candidate.id !== session.id
      );
      if (owner) {
        throw new Error(`Worktree binding is already owned by session ${owner.id}.`);
      }
    }
    ctx.fileBackend.sessions.set(session.id, {
      ...session,
      worktree_binding_id: worktreeBindingId,
      session_kind: sessionKind,
      pinned: session.pinned ?? 0,
      updated_at: now,
    });
    ctx.persistFileBackend();
    return;
  }
  if (worktreeBindingId) {
    const owner = ctx
      .sqlite()
      .prepare('SELECT id FROM sessions WHERE worktree_binding_id = ?')
      .get(worktreeBindingId) as { id: string } | undefined;
    if (owner && owner.id !== session.id) {
      throw new Error(`Worktree binding is already owned by session ${owner.id}.`);
    }
  }
  const stmt = ctx.sqlite().prepare(`
    INSERT INTO sessions (
      id, title, description, updated_at, mode, project_id, workspace_root,
      workspace_kind, worktree_binding_id, session_kind, parent_session_id, archived_at
      , pinned
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    session.id,
    session.title,
    session.description,
    now,
    session.mode,
    session.project_id ?? null,
    session.workspace_root ?? null,
    session.workspace_kind ?? 'projectless',
    worktreeBindingId,
    sessionKind,
    session.parent_session_id ?? null,
    null,
    session.pinned ?? 0
  );
}

export async function updateSession(
  ctx: DatabaseHelperContext,
  sessionId: string,
  updates: Partial<ChatSessionDB>
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    const existing = ctx.fileBackend.sessions.get(sessionId);
    if (existing) {
      const sessionKind = updates.session_kind ?? existing.session_kind ?? 'root';
      const worktreeBindingId =
        sessionKind === 'subagent'
          ? null
          : updates.worktree_binding_id === undefined
            ? (existing.worktree_binding_id ?? null)
            : updates.worktree_binding_id?.trim() || null;
      if (worktreeBindingId) {
        const owner = Array.from(ctx.fileBackend.sessions.values()).find(
          (candidate) =>
            candidate.worktree_binding_id === worktreeBindingId && candidate.id !== sessionId
        );
        if (owner) {
          throw new Error(`Worktree binding is already owned by session ${owner.id}.`);
        }
      }
      ctx.fileBackend.sessions.set(sessionId, {
        ...existing,
        ...updates,
        worktree_binding_id: worktreeBindingId,
        updated_at: new Date().toISOString(),
      });
      ctx.persistFileBackend();
    }
    return;
  }
  const fields: string[] = [];
  const values: unknown[] = [];
  const existing = ctx
    .sqlite()
    .prepare('SELECT session_kind, worktree_binding_id FROM sessions WHERE id = ?')
    .get(sessionId) as
    { session_kind?: string | null; worktree_binding_id?: string | null } | undefined;
  const sessionKind = updates.session_kind ?? existing?.session_kind ?? 'root';

  if (updates.title !== undefined) {
    fields.push('title = ?');
    values.push(updates.title);
  }
  if (updates.description !== undefined) {
    fields.push('description = ?');
    values.push(updates.description);
  }
  if (updates.mode !== undefined) {
    fields.push('mode = ?');
    values.push(updates.mode);
  }
  if (updates.project_id !== undefined) {
    fields.push('project_id = ?');
    values.push(updates.project_id);
  }
  if (updates.workspace_root !== undefined) {
    fields.push('workspace_root = ?');
    values.push(updates.workspace_root);
  }
  if (updates.workspace_kind !== undefined) {
    fields.push('workspace_kind = ?');
    values.push(updates.workspace_kind);
  }
  if (sessionKind === 'subagent') {
    fields.push('worktree_binding_id = ?');
    values.push(null);
  } else if (updates.worktree_binding_id !== undefined) {
    const worktreeBindingId = updates.worktree_binding_id?.trim() || null;
    if (worktreeBindingId) {
      const owner = ctx
        .sqlite()
        .prepare('SELECT id FROM sessions WHERE worktree_binding_id = ? AND id <> ?')
        .get(worktreeBindingId, sessionId) as { id: string } | undefined;
      if (owner) {
        throw new Error(`Worktree binding is already owned by session ${owner.id}.`);
      }
    }
    fields.push('worktree_binding_id = ?');
    values.push(worktreeBindingId);
  }
  if (updates.session_kind !== undefined) {
    fields.push('session_kind = ?');
    values.push(updates.session_kind);
  }
  if (updates.parent_session_id !== undefined) {
    fields.push('parent_session_id = ?');
    values.push(updates.parent_session_id);
  }
  if (updates.archived_at !== undefined) {
    fields.push('archived_at = ?');
    values.push(updates.archived_at);
  }
  if (updates.pinned !== undefined) {
    fields.push('pinned = ?');
    values.push(updates.pinned ? 1 : 0);
  }
  const goalFields = [
    'goal_objective',
    'goal_status',
    'goal_token_budget',
    'goal_tokens_used',
    'goal_time_used_seconds',
    'goal_created_at',
    'goal_updated_at',
  ] as const;
  for (const field of goalFields) {
    if (updates[field] !== undefined) {
      fields.push(`${field} = ?`);
      values.push(updates[field]);
    }
  }
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(sessionId);

  const stmt = ctx.sqlite().prepare(`UPDATE sessions SET ${fields.join(', ')} WHERE id = ?`);
  stmt.run(...values);
}

export async function setSessionGoal(
  ctx: DatabaseHelperContext,
  sessionId: string,
  patch: Partial<Pick<ChatSessionDB, 'goal_objective' | 'goal_status' | 'goal_token_budget'>>
): Promise<ChatSessionDB | undefined> {
  const existing = await getSessionById(ctx, sessionId);
  if (!existing) return undefined;
  const now = new Date().toISOString();
  const updates: Partial<ChatSessionDB> = { ...patch, goal_updated_at: now };
  if (patch.goal_objective !== undefined && existing.goal_created_at == null) {
    updates.goal_created_at = now;
  }
  await updateSession(ctx, sessionId, updates);
  return getSessionById(ctx, sessionId);
}

export async function clearSessionGoal(
  ctx: DatabaseHelperContext,
  sessionId: string
): Promise<boolean> {
  const existing = await getSessionById(ctx, sessionId);
  if (!existing) return false;
  await updateSession(ctx, sessionId, {
    goal_objective: null,
    goal_status: null,
    goal_token_budget: null,
    goal_tokens_used: 0,
    goal_time_used_seconds: 0,
    goal_created_at: null,
    goal_updated_at: null,
  });
  return true;
}

export async function recordSessionGoalUsage(
  ctx: DatabaseHelperContext,
  sessionId: string,
  inputTokens: number,
  outputTokens: number,
  elapsedMs: number
): Promise<ChatSessionDB | undefined> {
  const existing = await getSessionById(ctx, sessionId);
  if (!existing?.goal_objective) return existing;
  const tokens = Math.max(0, inputTokens) + Math.max(0, outputTokens);
  const nextUsed = (existing.goal_tokens_used ?? 0) + tokens;
  const nextTime = (existing.goal_time_used_seconds ?? 0) + Math.max(0, elapsedMs) / 1000;
  const budgetLimited =
    existing.goal_token_budget != null && nextUsed >= existing.goal_token_budget;
  await updateSession(ctx, sessionId, {
    goal_tokens_used: nextUsed,
    goal_time_used_seconds: nextTime,
    goal_status: budgetLimited ? 'budgetLimited' : (existing.goal_status ?? 'active'),
    goal_updated_at: new Date().toISOString(),
  });
  return getSessionById(ctx, sessionId);
}

export async function archiveSession(ctx: DatabaseHelperContext, sessionId: string): Promise<void> {
  await ctx.ensureReady();
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    const existing = ctx.fileBackend.sessions.get(sessionId);
    if (existing) {
      ctx.fileBackend.sessions.set(sessionId, {
        ...existing,
        archived_at: now,
        updated_at: now,
      });
      ctx.persistFileBackend();
    }
    return;
  }
  const stmt = ctx.sqlite().prepare(`
    UPDATE sessions
    SET archived_at = ?, updated_at = ?
    WHERE id = ?
  `);
  stmt.run(now, now, sessionId);
}

export async function unarchiveSession(
  ctx: DatabaseHelperContext,
  sessionId: string
): Promise<void> {
  await ctx.ensureReady();
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    const existing = ctx.fileBackend.sessions.get(sessionId);
    if (existing) {
      ctx.fileBackend.sessions.set(sessionId, {
        ...existing,
        archived_at: null,
        updated_at: now,
      });
      ctx.persistFileBackend();
    }
    return;
  }
  const stmt = ctx.sqlite().prepare(`
    UPDATE sessions
    SET archived_at = NULL, updated_at = ?
    WHERE id = ?
  `);
  stmt.run(now, sessionId);
}

function restoreMapSnapshot<K, V>(target: Map<K, V>, snapshot: Map<K, V>): void {
  target.clear();
  for (const [key, value] of snapshot) target.set(key, value);
}

export async function deleteSession(ctx: DatabaseHelperContext, sessionId: string): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    const snapshots = {
      sessions: new Map(ctx.fileBackend.sessions),
      messages: new Map(ctx.fileBackend.messages),
      contextSummaries: new Map(ctx.fileBackend.contextSummaries),
      toolDigests: new Map(ctx.fileBackend.toolDigests),
      runEvents: new Map(ctx.fileBackend.runEvents),
      runtimeEvents: new Map(ctx.fileBackend.runtimeEvents),
      threadTodos: new Map(ctx.fileBackend.threadTodos),
      subAgentTasks: new Map(ctx.fileBackend.subAgentTasks),
      terminalSessions: new Map(ctx.fileBackend.terminalSessions),
      threadComposerStates: new Map(ctx.fileBackend.threadComposerStates ?? []),
      threadTurnQueue: new Map(ctx.fileBackend.threadTurnQueue ?? []),
    };
    const sessionIds = new Set<string>();
    const queue = [sessionId];
    while (queue.length > 0) {
      const currentId = queue.shift()!;
      if (sessionIds.has(currentId)) continue;
      sessionIds.add(currentId);
      for (const session of ctx.fileBackend.sessions.values()) {
        if (session.parent_session_id === currentId && !sessionIds.has(session.id)) {
          queue.push(session.id);
        }
      }
    }
    for (const id of sessionIds) {
      ctx.fileBackend.sessions.delete(id);
      ctx.fileBackend.messages.delete(id);
      ctx.fileBackend.contextSummaries.delete(id);
      ctx.fileBackend.toolDigests.delete(id);
      ctx.fileBackend.runEvents.delete(id);
      ctx.fileBackend.runtimeEvents.delete(id);
      ctx.fileBackend.threadTodos.delete(id);
      ctx.fileBackend.threadComposerStates?.delete(id);
      for (const [turnId, turn] of ctx.fileBackend.threadTurnQueue ?? []) {
        if (turn.thread_id === id) ctx.fileBackend.threadTurnQueue?.delete(turnId);
      }
    }
    for (const [taskId, task] of ctx.fileBackend.subAgentTasks.entries()) {
      if (
        (task.parent_session_id && sessionIds.has(task.parent_session_id)) ||
        sessionIds.has(task.child_session_id)
      ) {
        ctx.fileBackend.subAgentTasks.delete(taskId);
      }
    }
    for (const [terminalId, terminal] of ctx.fileBackend.terminalSessions.entries()) {
      if (terminal.task_session_id && sessionIds.has(terminal.task_session_id)) {
        ctx.fileBackend.terminalSessions.delete(terminalId);
      }
    }
    try {
      ctx.persistFileBackend();
    } catch (error) {
      restoreMapSnapshot(ctx.fileBackend.sessions, snapshots.sessions);
      restoreMapSnapshot(ctx.fileBackend.messages, snapshots.messages);
      restoreMapSnapshot(ctx.fileBackend.contextSummaries, snapshots.contextSummaries);
      restoreMapSnapshot(ctx.fileBackend.toolDigests, snapshots.toolDigests);
      restoreMapSnapshot(ctx.fileBackend.runEvents, snapshots.runEvents);
      restoreMapSnapshot(ctx.fileBackend.runtimeEvents, snapshots.runtimeEvents);
      restoreMapSnapshot(ctx.fileBackend.threadTodos, snapshots.threadTodos);
      restoreMapSnapshot(ctx.fileBackend.subAgentTasks, snapshots.subAgentTasks);
      restoreMapSnapshot(ctx.fileBackend.terminalSessions, snapshots.terminalSessions);
      if (ctx.fileBackend.threadComposerStates) {
        restoreMapSnapshot(ctx.fileBackend.threadComposerStates, snapshots.threadComposerStates);
      }
      if (ctx.fileBackend.threadTurnQueue) {
        restoreMapSnapshot(ctx.fileBackend.threadTurnQueue, snapshots.threadTurnQueue);
      }
      throw error;
    }
    return;
  }
  const database = ctx.sqlite();
  database.exec('BEGIN IMMEDIATE');
  try {
    const sessionIds = database
      .prepare(
        `WITH RECURSIVE session_tree(id) AS (
           SELECT id FROM sessions WHERE id = ?
           UNION
           SELECT sessions.id
           FROM sessions
           INNER JOIN session_tree ON sessions.parent_session_id = session_tree.id
         )
         SELECT id FROM session_tree`
      )
      .all(sessionId) as Array<{ id: string }>;
    if (sessionIds.length === 0) {
      database.exec('COMMIT');
      return;
    }
    const deleteSubagentTasks = database.prepare(
      'DELETE FROM subagent_tasks WHERE parent_session_id = ? OR child_session_id = ?'
    );
    const deleteThreadTodo = database.prepare('DELETE FROM thread_todos WHERE thread_id = ?');
    const deleteTerminalSessions = database.prepare(
      'DELETE FROM terminal_sessions WHERE task_session_id = ?'
    );
    const deleteSessionRow = database.prepare('DELETE FROM sessions WHERE id = ?');
    for (const { id } of sessionIds) {
      deleteSubagentTasks.run(id, id);
      deleteThreadTodo.run(id);
      deleteTerminalSessions.run(id);
    }
    for (const { id } of sessionIds.reverse()) deleteSessionRow.run(id);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export async function hasSessions(ctx: DatabaseHelperContext): Promise<boolean> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return ctx.fileBackend.sessions.size > 0;
  }
  const stmt = ctx.sqlite().prepare('SELECT COUNT(*) as count FROM sessions');
  const result = stmt.get() as { count: number };
  return result.count > 0;
}

// ─── Message CRUD ───

export async function getMessagesBySessionId(
  ctx: DatabaseHelperContext,
  sessionId: string
): Promise<ChatMessageDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return normalizeLegacyMessageRows(ctx.fileBackend.messages.get(sessionId) ?? []);
  }
  const stmt = ctx
    .sqlite()
    .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY timestamp ASC');
  return normalizeLegacyMessageRows(stmt.all(sessionId) as ChatMessageDB[]);
}

export interface GetMessagesPageOptions {
  sessionId: string;
  limit?: number;
  before?: string;
}

export interface MessagesPageResult {
  messages: ChatMessageDB[];
  hasMore: boolean;
}

export async function getMessagesPage(
  ctx: DatabaseHelperContext,
  options: GetMessagesPageOptions
): Promise<MessagesPageResult> {
  await ctx.ensureReady();
  const { sessionId, limit = 100, before } = options;
  const safeLimit = Math.max(1, Math.min(200, limit));

  if (ctx.backend === 'file') {
    const all = (ctx.fileBackend.messages.get(sessionId) ?? [])
      .slice()
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const filtered = before ? all.filter((m) => m.timestamp < before) : all;
    const messages = filtered.slice(-safeLimit);
    const hasMore = filtered.length > safeLimit;
    return { messages: normalizeLegacyMessageRows(messages), hasMore };
  }

  // Fetch one extra row to detect whether more pages exist.
  const stmt = ctx
    .sqlite()
    .prepare(
      'SELECT * FROM messages WHERE session_id = ? AND (? IS NULL OR timestamp < ?) ORDER BY timestamp DESC LIMIT ?'
    );
  const rows = stmt.all(
    sessionId,
    before ?? null,
    before ?? null,
    safeLimit + 1
  ) as ChatMessageDB[];
  const hasMore = rows.length > safeLimit;
  const messages = rows.slice(0, safeLimit).reverse(); // ASC order
  return { messages: normalizeLegacyMessageRows(messages), hasMore };
}

export async function createMessage(
  ctx: DatabaseHelperContext,
  message: Omit<ChatMessageDB, 'timestamp'>
): Promise<void> {
  await ctx.ensureReady();
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    const existing = Array.from(ctx.fileBackend.messages.values())
      .flat()
      .find((item) => item.id === message.id);
    if (existing) {
      assertCompatibleMessage(existing, message);
      const list = ctx.fileBackend.messages.get(existing.session_id) ?? [];
      const index = list.findIndex((item) => item.id === existing.id);
      list[index] = mergeMessageMetadata(existing, message);
      ctx.fileBackend.messages.set(existing.session_id, list);
      ctx.persistFileBackend();
      return;
    }
    const list = ctx.fileBackend.messages.get(message.session_id) ?? [];
    list.push({ ...message, timestamp: now });
    ctx.fileBackend.messages.set(message.session_id, list);
    const session = ctx.fileBackend.sessions.get(message.session_id);
    if (session) {
      session.updated_at = now;
    }
    ctx.persistFileBackend();
    return;
  }
  const existing = ctx.sqlite().prepare('SELECT * FROM messages WHERE id = ?').get(message.id) as
    ChatMessageDB | undefined;
  if (existing) {
    assertCompatibleMessage(existing, message);
    const merged = mergeMessageMetadata(existing, message);
    ctx
      .sqlite()
      .prepare('UPDATE messages SET tool_call = ?, plan_steps = ?, source = ? WHERE id = ?')
      .run(merged.tool_call, merged.plan_steps, merged.source, message.id);
    return;
  }
  const stmt = ctx.sqlite().prepare(`
    INSERT INTO messages (id, session_id, role, content, timestamp, tool_call, plan_steps, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    message.id,
    message.session_id,
    message.role,
    message.content,
    now,
    message.tool_call,
    message.plan_steps,
    message.source
  );
  ctx
    .sqlite()
    .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
    .run(now, message.session_id);
}

export async function deleteMessage(ctx: DatabaseHelperContext, messageId: string): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    for (const [sid, msgs] of ctx.fileBackend.messages.entries()) {
      const idx = msgs.findIndex((m) => m.id === messageId);
      if (idx >= 0) {
        msgs.splice(idx, 1);
        ctx.fileBackend.messages.set(sid, msgs);
        ctx.persistFileBackend();
        return;
      }
    }
    return;
  }
  const stmt = ctx.sqlite().prepare('DELETE FROM messages WHERE id = ?');
  stmt.run(messageId);
}

export async function deleteMessageForSession(
  ctx: DatabaseHelperContext,
  sessionId: string,
  messageId: string
): Promise<boolean> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    const messages = ctx.fileBackend.messages.get(sessionId) ?? [];
    const index = messages.findIndex((message) => message.id === messageId);
    if (index < 0) return false;
    messages.splice(index, 1);
    ctx.fileBackend.messages.set(sessionId, messages);
    ctx.persistFileBackend();
    return true;
  }
  const result = ctx
    .sqlite()
    .prepare('DELETE FROM messages WHERE id = ? AND session_id = ?')
    .run(messageId, sessionId) as { changes: number };
  return result.changes === 1;
}

export async function updateMessage(
  ctx: DatabaseHelperContext,
  messageId: string,
  content: string
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    for (const msgs of ctx.fileBackend.messages.values()) {
      const msg = msgs.find((m) => m.id === messageId);
      if (msg) {
        msg.content = content;
        ctx.persistFileBackend();
        return;
      }
    }
    return;
  }
  const stmt = ctx.sqlite().prepare('UPDATE messages SET content = ? WHERE id = ?');
  stmt.run(content, messageId);
}

export async function updateMessageForSession(
  ctx: DatabaseHelperContext,
  sessionId: string,
  messageId: string,
  content: string
): Promise<boolean> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    const message = (ctx.fileBackend.messages.get(sessionId) ?? []).find(
      (candidate) => candidate.id === messageId
    );
    if (!message) return false;
    message.content = content;
    ctx.persistFileBackend();
    return true;
  }
  const result = ctx
    .sqlite()
    .prepare('UPDATE messages SET content = ? WHERE id = ? AND session_id = ?')
    .run(content, messageId, sessionId) as { changes: number };
  return result.changes === 1;
}

export async function updateMessagePlanSteps(
  ctx: DatabaseHelperContext,
  messageId: string,
  planSteps?: string
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    for (const msgs of ctx.fileBackend.messages.values()) {
      const msg = msgs.find((m) => m.id === messageId);
      if (msg) {
        msg.plan_steps = planSteps;
        ctx.persistFileBackend();
        return;
      }
    }
    return;
  }
  const stmt = ctx.sqlite().prepare('UPDATE messages SET plan_steps = ? WHERE id = ?');
  stmt.run(planSteps ?? null, messageId);
}

export async function updateMessagePlanStepsForSession(
  ctx: DatabaseHelperContext,
  sessionId: string,
  messageId: string,
  planSteps?: string
): Promise<boolean> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    const message = (ctx.fileBackend.messages.get(sessionId) ?? []).find(
      (candidate) => candidate.id === messageId
    );
    if (!message) return false;
    message.plan_steps = planSteps;
    ctx.persistFileBackend();
    return true;
  }
  const result = ctx
    .sqlite()
    .prepare('UPDATE messages SET plan_steps = ? WHERE id = ? AND session_id = ?')
    .run(planSteps ?? null, messageId, sessionId) as { changes: number };
  return result.changes === 1;
}

// ─── Run Events ───

export async function getRunEventsBySessionId(
  ctx: DatabaseHelperContext,
  sessionId: string,
  limit = MAX_PERSISTED_EVENTS_PER_SESSION
): Promise<RunEventDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return (ctx.fileBackend.runEvents.get(sessionId) ?? [])
      .slice()
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      .slice(-limit);
  }

  const stmt = ctx.sqlite().prepare(`
    SELECT id, session_id, event_json, timestamp, created_at FROM (
      SELECT rowid AS _insertion_order, id, session_id, event_json, timestamp, created_at
      FROM run_events
      WHERE session_id = ?
      ORDER BY rowid DESC
      LIMIT ?
    )
    ORDER BY _insertion_order ASC
  `);
  return stmt.all(sessionId, limit) as RunEventDB[];
}

export async function getRuntimeEventsBySessionId(
  ctx: DatabaseHelperContext,
  sessionId: string,
  limit = MAX_PERSISTED_EVENTS_PER_SESSION
): Promise<RunEventDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return (ctx.fileBackend.runtimeEvents.get(sessionId) ?? []).slice(-limit);
  }

  const stmt = ctx.sqlite().prepare(`
    SELECT id, session_id, event_json, timestamp, created_at FROM (
      SELECT rowid AS _insertion_order, id, session_id, event_json, timestamp, created_at
      FROM runtime_events
      WHERE session_id = ?
      ORDER BY rowid DESC
      LIMIT ?
    )
    ORDER BY _insertion_order ASC
  `);
  return stmt.all(sessionId, limit) as RunEventDB[];
}

function coalesceRunEventRecords<T extends { id: string }>(records: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const record of records) {
    byId.delete(record.id);
    byId.set(record.id, record);
  }
  return Array.from(byId.values());
}

function assertFileRunEventOwnership(
  ctx: DatabaseHelperContext,
  sessionId: string,
  records: readonly { id: string }[]
): void {
  const incomingIds = new Set(records.map((record) => record.id));
  for (const [ownerSessionId, ownedRecords] of ctx.fileBackend.runEvents) {
    if (ownerSessionId === sessionId) continue;
    const conflict = ownedRecords.find((record) => incomingIds.has(record.id));
    if (conflict) {
      throw new Error(`Run event id "${conflict.id}" belongs to another session.`);
    }
  }
}

function assertSqliteRunEventOwnership(
  db: ReturnType<DatabaseHelperContext['sqlite']>,
  sessionId: string,
  records: readonly { id: string }[]
): void {
  const findConflict = db.prepare(
    'SELECT id FROM run_events WHERE id = ? AND session_id <> ? LIMIT 1'
  );
  for (const record of records) {
    const conflict = findConflict.get(record.id, sessionId) as { id: string } | undefined;
    if (conflict) {
      throw new Error(`Run event id "${conflict.id}" belongs to another session.`);
    }
  }
}

export async function replaceRunEvents(
  ctx: DatabaseHelperContext,
  sessionId: string,
  events: Array<Omit<RunEventDB, 'session_id' | 'created_at'> & { created_at?: string }>
): Promise<void> {
  await ctx.ensureReady();
  if (!(await getSessionById(ctx, sessionId))) {
    throw new Error(`Session not found: ${sessionId}`);
  }
  const records = coalesceRunEventRecords(
    events.slice(-MAX_PERSISTED_EVENTS_PER_SESSION).map((event) => ({
      ...event,
      session_id: sessionId,
      created_at: event.created_at ?? new Date().toISOString(),
    }))
  );

  if (ctx.backend === 'file') {
    assertFileRunEventOwnership(ctx, sessionId, records);
    ctx.fileBackend.runEvents.set(sessionId, records);
    ctx.persistFileBackend();
    return;
  }

  const db = ctx.sqlite();
  const stmt = db.prepare(`
    INSERT INTO run_events (id, session_id, event_json, timestamp, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    assertSqliteRunEventOwnership(db, sessionId, records);
    db.prepare('DELETE FROM run_events WHERE session_id = ?').run(sessionId);
    for (const record of records) {
      stmt.run(
        record.id,
        record.session_id,
        record.event_json,
        record.timestamp,
        record.created_at
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve the original ownership/delete/insert/commit failure.
    }
    throw error;
  }
}

export async function appendRunEvents(
  ctx: DatabaseHelperContext,
  sessionId: string,
  events: readonly RunEventDB[]
): Promise<void> {
  await ctx.ensureReady();
  if (events.length === 0) return;
  if (!(await getSessionById(ctx, sessionId))) {
    throw new Error(`Session not found: ${sessionId}`);
  }
  const records = coalesceRunEventRecords(
    events.map((event) => ({ ...event, session_id: sessionId }))
  );

  if (ctx.backend === 'file') {
    assertFileRunEventOwnership(ctx, sessionId, records);
    const existing = ctx.fileBackend.runEvents.get(sessionId) ?? [];
    const byId = new Map(existing.map((event) => [event.id, event]));
    for (const record of records) {
      byId.delete(record.id);
      byId.set(record.id, record);
    }
    ctx.fileBackend.runEvents.set(
      sessionId,
      Array.from(byId.values()).slice(-MAX_PERSISTED_EVENTS_PER_SESSION)
    );
    ctx.persistFileBackend();
    return;
  }

  const db = ctx.sqlite();
  const insert = db.prepare(`
    INSERT INTO run_events (id, session_id, event_json, timestamp, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      event_json = excluded.event_json,
      timestamp = excluded.timestamp,
      created_at = excluded.created_at
    WHERE run_events.session_id = excluded.session_id
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    assertSqliteRunEventOwnership(db, sessionId, records);
    for (const record of records) {
      insert.run(
        record.id,
        record.session_id,
        record.event_json,
        record.timestamp,
        record.created_at
      );
    }
    db.prepare(
      `
      DELETE FROM run_events
      WHERE session_id = ?
        AND rowid NOT IN (
          SELECT rowid FROM run_events
          WHERE session_id = ?
          ORDER BY rowid DESC
          LIMIT ${MAX_PERSISTED_EVENTS_PER_SESSION}
        )
    `
    ).run(sessionId, sessionId);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve the original insert/prune/commit failure.
    }
    throw error;
  }
}

export async function appendRuntimeEvents(
  ctx: DatabaseHelperContext,
  sessionId: string,
  events: readonly RunEventDB[]
): Promise<void> {
  await ctx.ensureReady();
  if (events.length === 0) return;
  const records = events.map((event) => ({ ...event, session_id: sessionId }));

  if (ctx.backend === 'file') {
    const existing = ctx.fileBackend.runtimeEvents.get(sessionId) ?? [];
    const byId = new Map(existing.map((event) => [event.id, event]));
    for (const record of records) {
      byId.delete(record.id);
      byId.set(record.id, record);
    }
    ctx.fileBackend.runtimeEvents.set(
      sessionId,
      Array.from(byId.values()).slice(-MAX_PERSISTED_EVENTS_PER_SESSION)
    );
    ctx.persistFileBackend();
    return;
  }

  const db = ctx.sqlite();
  const insert = db.prepare(`
    INSERT OR REPLACE INTO runtime_events (id, session_id, event_json, timestamp, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const record of records) {
      insert.run(
        record.id,
        record.session_id,
        record.event_json,
        record.timestamp,
        record.created_at
      );
    }
    db.prepare(
      `
      DELETE FROM runtime_events
      WHERE session_id = ?
        AND rowid NOT IN (
          SELECT rowid FROM runtime_events
          WHERE session_id = ?
          ORDER BY rowid DESC
          LIMIT ${MAX_PERSISTED_EVENTS_PER_SESSION}
        )
    `
    ).run(sessionId, sessionId);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve the original insert/prune/commit failure.
    }
    throw error;
  }
}

// ─── Thread Todos ───

export async function getThreadTodos(
  ctx: DatabaseHelperContext,
  threadId: string
): Promise<ThreadTodoDB | undefined> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return ctx.fileBackend.threadTodos.get(threadId);
  }
  const stmt = ctx.sqlite().prepare('SELECT * FROM thread_todos WHERE thread_id = ?');
  return (stmt.get(threadId) as ThreadTodoDB | undefined) ?? undefined;
}

export async function upsertThreadTodos(
  ctx: DatabaseHelperContext,
  threadId: string,
  todosJson: string,
  updatedAt: string
): Promise<void> {
  await ctx.ensureReady();
  const record: ThreadTodoDB = {
    thread_id: threadId,
    todos_json: todosJson,
    updated_at: updatedAt,
  };
  if (ctx.backend === 'file') {
    ctx.fileBackend.threadTodos.set(threadId, record);
    ctx.persistFileBackend();
    return;
  }
  ctx
    .sqlite()
    .prepare(
      `INSERT INTO thread_todos (thread_id, todos_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET todos_json = excluded.todos_json, updated_at = excluded.updated_at`
    )
    .run(threadId, todosJson, updatedAt);
}

// ─── Context Summaries ───

export async function getContextSummariesBySessionId(
  ctx: DatabaseHelperContext,
  sessionId: string,
  limit = 4
): Promise<ContextSummaryDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return (ctx.fileBackend.contextSummaries.get(sessionId) ?? [])
      .slice()
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, limit);
  }

  const stmt = ctx.sqlite().prepare(`
    SELECT * FROM context_summaries
    WHERE session_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `);
  return stmt.all(sessionId, limit) as ContextSummaryDB[];
}

export async function getContextSummaryForRange(
  ctx: DatabaseHelperContext,
  sessionId: string,
  rangeStartMessageId: string,
  rangeEndMessageId: string
): Promise<ContextSummaryDB | undefined> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return (ctx.fileBackend.contextSummaries.get(sessionId) ?? []).find(
      (summary) =>
        summary.range_start_message_id === rangeStartMessageId &&
        summary.range_end_message_id === rangeEndMessageId
    );
  }

  const stmt = ctx.sqlite().prepare(`
    SELECT * FROM context_summaries
    WHERE session_id = ? AND range_start_message_id = ? AND range_end_message_id = ?
    ORDER BY created_at DESC
    LIMIT 1
  `);
  return stmt.get(sessionId, rangeStartMessageId, rangeEndMessageId) as
    ContextSummaryDB | undefined;
}

export async function createContextSummary(
  ctx: DatabaseHelperContext,
  summary: Omit<ContextSummaryDB, 'created_at'> & { created_at?: string }
): Promise<ContextSummaryDB> {
  await ctx.ensureReady();
  const record: ContextSummaryDB = {
    ...summary,
    created_at: summary.created_at ?? new Date().toISOString(),
  };

  if (ctx.backend === 'file') {
    const list = ctx.fileBackend.contextSummaries.get(record.session_id) ?? [];
    const existingIndex = list.findIndex((item) => item.id === record.id);
    if (existingIndex >= 0) {
      list[existingIndex] = record;
    } else {
      list.push(record);
    }
    ctx.fileBackend.contextSummaries.set(record.session_id, list);
    ctx.persistFileBackend();
    return record;
  }

  const stmt = ctx.sqlite().prepare(`
    INSERT OR REPLACE INTO context_summaries (
      id,
      session_id,
      range_start_message_id,
      range_end_message_id,
      summary,
      decisions_json,
      todos_json,
      files_json,
      open_questions_json,
      tokens_before,
      tokens_after,
      created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    record.id,
    record.session_id,
    record.range_start_message_id,
    record.range_end_message_id,
    record.summary,
    record.decisions_json,
    record.todos_json,
    record.files_json,
    record.open_questions_json,
    record.tokens_before,
    record.tokens_after,
    record.created_at
  );
  return record;
}

// ─── Tool Digests ───

export async function getToolDigestsBySessionId(
  ctx: DatabaseHelperContext,
  sessionId: string,
  limit = 8
): Promise<ToolDigestDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return (ctx.fileBackend.toolDigests.get(sessionId) ?? [])
      .slice()
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, limit);
  }

  const stmt = ctx.sqlite().prepare(`
    SELECT * FROM tool_digests
    WHERE session_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `);
  return stmt.all(sessionId, limit) as ToolDigestDB[];
}

export async function createToolDigest(
  ctx: DatabaseHelperContext,
  digest: Omit<ToolDigestDB, 'created_at'> & { created_at?: string }
): Promise<ToolDigestDB> {
  await ctx.ensureReady();
  const record: ToolDigestDB = {
    ...digest,
    created_at: digest.created_at ?? new Date().toISOString(),
  };

  if (ctx.backend === 'file') {
    const list = ctx.fileBackend.toolDigests.get(record.session_id) ?? [];
    const existingIndex = list.findIndex((item) => item.id === record.id);
    if (existingIndex >= 0) {
      list[existingIndex] = record;
    } else {
      list.push(record);
    }
    ctx.fileBackend.toolDigests.set(record.session_id, list);
    ctx.persistFileBackend();
    return record;
  }

  const stmt = ctx.sqlite().prepare(`
    INSERT OR REPLACE INTO tool_digests (
      id,
      session_id,
      run_id,
      step_id,
      tool_name,
      status,
      input_json,
      raw_result,
      digest,
      tokens_before,
      tokens_after,
      created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    record.id,
    record.session_id,
    record.run_id ?? null,
    record.step_id ?? null,
    record.tool_name,
    record.status,
    record.input_json ?? null,
    record.raw_result ?? null,
    record.digest,
    record.tokens_before ?? null,
    record.tokens_after ?? null,
    record.created_at
  );
  return record;
}

// ─── Message Merge Helpers ───

function assertCompatibleMessage(
  existing: ChatMessageDB,
  incoming: Omit<ChatMessageDB, 'timestamp'>
): void {
  if (
    existing.session_id !== incoming.session_id ||
    existing.role !== incoming.role ||
    existing.content !== incoming.content
  ) {
    throw new Error(`Conflicting message id: ${incoming.id}`);
  }
}

function mergeMessageMetadata(
  existing: ChatMessageDB,
  incoming: Omit<ChatMessageDB, 'timestamp'>
): ChatMessageDB {
  return {
    ...existing,
    tool_call: incoming.tool_call ?? existing.tool_call,
    plan_steps: incoming.plan_steps ?? existing.plan_steps,
    source: incoming.source ?? existing.source,
  };
}
