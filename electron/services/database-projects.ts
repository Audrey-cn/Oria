/**
 * Project, terminal, plugin audit, and review database helpers.
 * Extracted from database.ts to keep the main file under the 600-line target.
 */

import type { DatabaseHelperContext } from './database-helpers';
import type { ProjectDB, TerminalSessionDB, PluginExecutionAuditDB } from './database-types';

// ─── Project CRUD ───

export async function getAllProjects(ctx: DatabaseHelperContext): Promise<ProjectDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return Array.from(ctx.fileBackend.projects.values()).sort(
      (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    );
  }
  const stmt = ctx.sqlite().prepare('SELECT * FROM projects ORDER BY updated_at DESC');
  return stmt.all() as ProjectDB[];
}

export async function getProjectByRootPath(
  ctx: DatabaseHelperContext,
  rootPath: string
): Promise<ProjectDB | undefined> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    for (const p of ctx.fileBackend.projects.values()) {
      if (p.root_path === rootPath) return p;
    }
    return undefined;
  }
  const stmt = ctx.sqlite().prepare('SELECT * FROM projects WHERE root_path = ?');
  return stmt.get(rootPath) as ProjectDB | undefined;
}

export async function createProject(
  ctx: DatabaseHelperContext,
  project: {
    id: string;
    name: string;
    rootPath: string;
    description?: string;
  }
): Promise<ProjectDB> {
  await ctx.ensureReady();
  const now = new Date().toISOString();
  const record: ProjectDB = {
    id: project.id,
    name: project.name,
    root_path: project.rootPath,
    description: project.description ?? '',
    created_at: now,
    updated_at: now,
    last_opened_at: now,
  };
  if (ctx.backend === 'file') {
    ctx.fileBackend.projects.set(project.id, record);
    ctx.persistFileBackend();
    return record;
  }
  const stmt = ctx.sqlite().prepare(`
    INSERT INTO projects (id, name, root_path, description, created_at, updated_at, last_opened_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    record.id,
    record.name,
    record.root_path,
    record.description,
    record.created_at,
    record.updated_at,
    record.last_opened_at
  );
  return record;
}

export async function touchProject(ctx: DatabaseHelperContext, projectId: string): Promise<void> {
  await ctx.ensureReady();
  const now = new Date().toISOString();
  if (ctx.backend === 'file') {
    const p = ctx.fileBackend.projects.get(projectId);
    if (p) {
      p.updated_at = now;
      p.last_opened_at = now;
      ctx.persistFileBackend();
    }
    return;
  }
  const stmt = ctx
    .sqlite()
    .prepare('UPDATE projects SET updated_at = ?, last_opened_at = ? WHERE id = ?');
  stmt.run(now, now, projectId);
}

export async function deleteProject(ctx: DatabaseHelperContext, projectId: string): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.fileBackend.projects.delete(projectId);
    ctx.persistFileBackend();
    return;
  }
  const stmt = ctx.sqlite().prepare('DELETE FROM projects WHERE id = ?');
  stmt.run(projectId);
}

// ─── Terminal Sessions ───

export async function createTerminalSession(
  ctx: DatabaseHelperContext,
  session: {
    id: string;
    taskSessionId: string;
    workspaceRoot: string;
    name: string;
    cwd: string;
    shell: string;
    createdAt: string;
  }
): Promise<TerminalSessionDB> {
  await ctx.ensureReady();
  const record: TerminalSessionDB = {
    id: session.id,
    task_session_id: session.taskSessionId,
    workspace_root: session.workspaceRoot,
    name: session.name,
    cwd: session.cwd,
    shell: session.shell,
    created_at: session.createdAt,
  };
  if (ctx.backend === 'file') {
    ctx.fileBackend.terminalSessions.set(session.id, record);
    ctx.persistFileBackend();
    return record;
  }
  const stmt = ctx.sqlite().prepare(
    `INSERT OR REPLACE INTO terminal_sessions
       (id, task_session_id, workspace_root, name, cwd, shell, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  stmt.run(
    record.id,
    record.task_session_id,
    record.workspace_root,
    record.name,
    record.cwd,
    record.shell,
    record.created_at
  );
  return record;
}

export async function deleteTerminalSession(
  ctx: DatabaseHelperContext,
  sessionId: string
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.fileBackend.terminalSessions.delete(sessionId);
    ctx.persistFileBackend();
    return;
  }
  ctx.sqlite().prepare('DELETE FROM terminal_sessions WHERE id = ?').run(sessionId);
}

export async function renameTerminalSession(
  ctx: DatabaseHelperContext,
  sessionId: string,
  name: string
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    const session = ctx.fileBackend.terminalSessions.get(sessionId);
    if (session) {
      session.name = name;
      ctx.persistFileBackend();
    }
    return;
  }
  ctx.sqlite().prepare('UPDATE terminal_sessions SET name = ? WHERE id = ?').run(name, sessionId);
}

export async function listTerminalSessions(
  ctx: DatabaseHelperContext,
  taskSessionId?: string
): Promise<TerminalSessionDB[]> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    return Array.from(ctx.fileBackend.terminalSessions.values())
      .filter((session) => !taskSessionId || session.task_session_id === taskSessionId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }
  const stmt = ctx
    .sqlite()
    .prepare(
      taskSessionId
        ? 'SELECT * FROM terminal_sessions WHERE task_session_id = ? ORDER BY created_at DESC'
        : 'SELECT * FROM terminal_sessions ORDER BY created_at DESC'
    );
  return stmt.all(...(taskSessionId ? [taskSessionId] : [])) as TerminalSessionDB[];
}

// ─── Plugin Execution Audit ───

export async function recordPluginExecutionAudit(
  ctx: DatabaseHelperContext,
  audit: PluginExecutionAuditDB
): Promise<PluginExecutionAuditDB> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.fileBackend.pluginExecutionAudit.set(audit.id, audit);
    ctx.persistFileBackend();
    return audit;
  }

  ctx
    .sqlite()
    .prepare(
      `
      INSERT OR REPLACE INTO plugin_execution_audit (
        id,
        timestamp,
        plugin_id,
        tool_name,
        status,
        session_id,
        runner,
        command,
        script_path,
        exit_code,
        message,
        error
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
    )
    .run(
      audit.id,
      audit.timestamp,
      audit.plugin_id,
      audit.tool_name,
      audit.status,
      audit.session_id ?? null,
      audit.runner ?? null,
      audit.command ?? null,
      audit.script_path ?? null,
      audit.exit_code ?? null,
      audit.message ?? null,
      audit.error ?? null
    );
  return audit;
}

export async function listPluginExecutionAudit(
  ctx: DatabaseHelperContext,
  limit = 100
): Promise<PluginExecutionAuditDB[]> {
  await ctx.ensureReady();
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
  if (ctx.backend === 'file') {
    return Array.from(ctx.fileBackend.pluginExecutionAudit.values())
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, safeLimit);
  }

  return ctx
    .sqlite()
    .prepare(
      `
      SELECT * FROM plugin_execution_audit
      ORDER BY timestamp DESC
      LIMIT ?
    `
    )
    .all(safeLimit) as PluginExecutionAuditDB[];
}

export async function clearPluginExecutionAudit(ctx: DatabaseHelperContext): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.fileBackend.pluginExecutionAudit.clear();
    ctx.persistFileBackend();
    return;
  }
  ctx.sqlite().prepare('DELETE FROM plugin_execution_audit').run();
}

// ─── Review Sessions ───

export async function createReviewSession(
  ctx: DatabaseHelperContext,
  session: {
    id: string;
    title?: string;
    scopeDescription?: string;
    modelId?: string;
    status: string;
    totalFindings: number;
    fixedFindings: number;
    createdAt: string;
  }
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.warnReviewUnavailable('createReviewSession');
    return;
  }
  ctx
    .sqlite()
    .prepare(
      'INSERT INTO review_sessions (id, title, scope_description, model_id, status, total_findings, fixed_findings, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      session.id,
      session.title ?? null,
      session.scopeDescription ?? null,
      session.modelId ?? null,
      session.status,
      session.totalFindings,
      session.fixedFindings,
      session.createdAt
    );
}

export async function updateReviewSession(
  ctx: DatabaseHelperContext,
  session: {
    id: string;
    status: string;
    totalFindings: number;
    fixedFindings: number;
  }
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.warnReviewUnavailable('updateReviewSession');
    return;
  }
  ctx
    .sqlite()
    .prepare(
      'UPDATE review_sessions SET status = ?, total_findings = ?, fixed_findings = ?, completed_at = ? WHERE id = ?'
    )
    .run(
      session.status,
      session.totalFindings,
      session.fixedFindings,
      new Date().toISOString(),
      session.id
    );
}

export async function listReviewSessions(ctx: DatabaseHelperContext): Promise<
  Array<{
    id: string;
    title: string | null;
    scopeDescription: string | null;
    modelId: string | null;
    status: string;
    totalFindings: number;
    fixedFindings: number;
    createdAt: string;
    completedAt: string | null;
  }>
> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.warnReviewUnavailable('listReviewSessions');
    return [];
  }
  return ctx
    .sqlite()
    .prepare(
      'SELECT id, title, scope_description as scopeDescription, model_id as modelId, status, total_findings as totalFindings, fixed_findings as fixedFindings, created_at as createdAt, completed_at as completedAt FROM review_sessions ORDER BY created_at DESC LIMIT 20'
    )
    .all() as Array<{
    id: string;
    title: string | null;
    scopeDescription: string | null;
    modelId: string | null;
    status: string;
    totalFindings: number;
    fixedFindings: number;
    createdAt: string;
    completedAt: string | null;
  }>;
}

export async function addReviewFinding(
  ctx: DatabaseHelperContext,
  finding: {
    id: string;
    sessionId: string;
    filePath: string;
    lineStart?: number;
    lineEnd?: number;
    severity: string;
    checker: string;
    title: string;
    description: string;
    suggestion?: string;
    confidence?: string;
    status: string;
  }
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.warnReviewUnavailable('addReviewFinding');
    return;
  }
  ctx
    .sqlite()
    .prepare(
      'INSERT INTO review_findings (id, session_id, file_path, line_start, line_end, severity, checker, title, description, suggestion, confidence, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      finding.id,
      finding.sessionId,
      finding.filePath,
      finding.lineStart ?? null,
      finding.lineEnd ?? null,
      finding.severity,
      finding.checker,
      finding.title,
      finding.description,
      finding.suggestion ?? null,
      finding.confidence ?? null,
      finding.status
    );
}

export async function getReviewFindings(
  ctx: DatabaseHelperContext,
  sessionId: string
): Promise<
  Array<{
    id: string;
    sessionId: string;
    filePath: string;
    lineStart: number | null;
    lineEnd: number | null;
    severity: string;
    checker: string;
    title: string;
    description: string;
    suggestion: string | null;
    confidence: string | null;
    status: string;
    fixedAt: string | null;
  }>
> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.warnReviewUnavailable('getReviewFindings');
    return [];
  }
  return ctx
    .sqlite()
    .prepare(
      'SELECT id, session_id as sessionId, file_path as filePath, line_start as lineStart, line_end as lineEnd, severity, checker, title, description, suggestion, confidence, status, fixed_at as fixedAt FROM review_findings WHERE session_id = ? ORDER BY severity DESC, file_path ASC'
    )
    .all(sessionId) as Array<{
    id: string;
    sessionId: string;
    filePath: string;
    lineStart: number | null;
    lineEnd: number | null;
    severity: string;
    checker: string;
    title: string;
    description: string;
    suggestion: string | null;
    confidence: string | null;
    status: string;
    fixedAt: string | null;
  }>;
}

export async function listReviewSessionsInternal(
  ctx: DatabaseHelperContext,
  limit: number
): Promise<Array<{ id: string; createdAt: string }>> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.warnReviewUnavailable('listReviewSessionsInternal');
    return [];
  }
  return ctx
    .sqlite()
    .prepare(
      'SELECT id, created_at as createdAt FROM review_sessions ORDER BY created_at DESC LIMIT ?'
    )
    .all(limit) as Array<{ id: string; createdAt: string }>;
}

export async function deleteReviewSession(
  ctx: DatabaseHelperContext,
  sessionId: string
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.warnReviewUnavailable('deleteReviewSession');
    return;
  }
  ctx.sqlite().prepare('DELETE FROM review_findings WHERE session_id = ?').run(sessionId);
  ctx.sqlite().prepare('DELETE FROM review_sessions WHERE id = ?').run(sessionId);
}

export async function updateFindingStatus(
  ctx: DatabaseHelperContext,
  findingId: string,
  status: string
): Promise<void> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    ctx.warnReviewUnavailable('updateFindingStatus');
    return;
  }
  const fixedAt = status === 'fixed' ? new Date().toISOString() : null;
  ctx
    .sqlite()
    .prepare('UPDATE review_findings SET status = ?, fixed_at = COALESCE(?, fixed_at) WHERE id = ?')
    .run(status, fixedAt, findingId);
}
