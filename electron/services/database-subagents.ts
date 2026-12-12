import type { DatabaseHelperContext } from './database-helpers';
import type { SubAgentTaskDB } from './database-types';

export async function upsertSubAgentTask(
  ctx: DatabaseHelperContext,
  task: SubAgentTaskDB
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.fileBackend.subAgentTasks.set(task.id, { ...task });
    ctx.persistFileBackend();
    return;
  }

  ctx
    .sqlite()
    .prepare(
      `
        INSERT INTO subagent_tasks (
          id, role, description, prompt, status, result, error, parent_task_id,
          parent_session_id, child_session_id, project_context, depth, created_at,
          started_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          role = excluded.role,
          description = excluded.description,
          prompt = excluded.prompt,
          status = excluded.status,
          result = excluded.result,
          error = excluded.error,
          parent_task_id = excluded.parent_task_id,
          parent_session_id = excluded.parent_session_id,
          child_session_id = excluded.child_session_id,
          project_context = excluded.project_context,
          depth = excluded.depth,
          started_at = excluded.started_at,
          completed_at = excluded.completed_at
      `
    )
    .run(
      task.id,
      task.role,
      task.description,
      task.prompt,
      task.status,
      task.result ?? null,
      task.error ?? null,
      task.parent_task_id ?? null,
      task.parent_session_id ?? null,
      task.child_session_id,
      task.project_context ?? null,
      task.depth,
      task.created_at,
      task.started_at ?? null,
      task.completed_at ?? null
    );
}

export async function getSubAgentTasksByParentSession(
  ctx: DatabaseHelperContext,
  parentSessionId: string
): Promise<SubAgentTaskDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return Array.from(ctx.fileBackend.subAgentTasks.values())
      .filter((task) => task.parent_session_id === parentSessionId)
      .sort((left, right) => left.created_at.localeCompare(right.created_at));
  }

  return ctx
    .sqlite()
    .prepare(
      `
        SELECT * FROM subagent_tasks
        WHERE parent_session_id = ?
        ORDER BY created_at ASC
      `
    )
    .all(parentSessionId) as SubAgentTaskDB[];
}
