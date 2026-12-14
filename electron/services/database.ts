import * as electron from 'electron';
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import * as path from 'path';
import type {
  ChatMessageDB,
  ChatSessionDB,
  ProjectDB,
  ContextSummaryDB,
  ToolDigestDB,
  RunEventDB,
  TerminalSessionDB,
  PluginExecutionAuditDB,
  ThreadTodoDB,
  SubAgentTaskDB,
  ThreadComposerStateDB,
  ThreadTurnQueueDB,
  DatabaseBackend,
  SQLiteDatabase,
} from './database-types';
export type {
  ContextSummaryDB,
  ToolDigestDB,
  RunEventDB,
  PluginExecutionAuditDB,
  PermissionGrantDB,
  PermissionDecisionAuditDB,
} from './database-types';
import { FileBackend } from './database-file-backend';
import type { DatabaseHelperContext } from './database-helpers';
import * as sessions from './database-sessions';
import * as projects from './database-projects';
import * as subagents from './database-subagents';
import * as threadState from './database-thread-state';
import * as executionPolicy from './database-execution-policy';
import type { PermissionGrant } from '../modules/execution-policy/permission-grants';
import type { PermissionRequest } from '../modules/execution-policy/types';
import type { PermissionDecisionAudit } from '../modules/execution-policy/audit-recorder';
import { emitAppProtocolInvalidation } from '../shared/app-protocol-signals';

export { MAX_PERSISTED_EVENTS_PER_SESSION } from './database-sessions';

type OpenDatabase = new (
  filename: string,
  options?: { readonly?: boolean; fileMustExist?: boolean; timeout?: number }
) => SQLiteDatabase;

interface DatabaseOpenFailure {
  kind: 'corrupt' | 'open-failed';
  dbPath: string;
  code?: string;
  message: string;
  backupPath?: string;
  backupError?: string;
}

function checkIntegrity(db: SQLiteDatabase): void {
  const row = db.prepare('PRAGMA quick_check(1)').get() as { quick_check: string } | undefined;
  if (row?.quick_check !== 'ok') {
    throw Object.assign(
      new Error(`SQLite integrity check failed: ${row?.quick_check ?? 'no result'}`),
      {
        code: 'SQLITE_CORRUPT',
      }
    );
  }
}

function checkExistingDatabase(Database: OpenDatabase, dbPath: string, timeout?: number): void {
  // Closing a writable WAL connection can checkpoint it. Inspect history read-only first.
  const reader =
    timeout === undefined
      ? new Database(dbPath, { readonly: true })
      : new Database(dbPath, { readonly: true, timeout });
  try {
    checkIntegrity(reader);
  } finally {
    reader.close();
  }
}

function flushLegacyDatabase(Database: OpenDatabase, legacyPath: string): void {
  const db = new Database(legacyPath, { fileMustExist: true, timeout: 0 });
  try {
    const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number };
    const busy = () =>
      Object.assign(new Error('Legacy SQLite database is in use'), { code: 'SQLITE_BUSY' });
    if (checkpoint.busy !== 0) throw busy();
    const mode = db.prepare('PRAGMA journal_mode=DELETE').get() as { journal_mode: string };
    if (mode.journal_mode !== 'delete') throw busy();
  } finally {
    db.close();
  }
}

function removeEmptyLegacySidecars(legacyPath: string): void {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = legacyPath + suffix;
    try {
      const info = lstatSync(sidecar, { throwIfNoEntry: false });
      if (info?.isFile() && info.size === 0) unlinkSync(sidecar);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[DatabaseService] Could not remove empty legacy SQLite sidecar:', error);
      }
    }
  }
}

function preserveDatabase(failure: DatabaseOpenFailure): void {
  const backup = `${failure.dbPath}.corrupt.bak`;
  try {
    copyFileSync(failure.dbPath, backup, constants.COPYFILE_EXCL);
    failure.backupPath = backup;
    // A WAL may contain committed history that has not reached the main file.
    for (const suffix of ['-wal', '-journal']) {
      const sidecar = failure.dbPath + suffix;
      if (existsSync(sidecar)) copyFileSync(sidecar, backup + suffix, constants.COPYFILE_EXCL);
    }
  } catch (error) {
    if (
      !failure.backupPath &&
      (error as NodeJS.ErrnoException).code === 'EEXIST' &&
      lstatSync(backup, { throwIfNoEntry: false })?.isFile()
    ) {
      failure.backupPath = backup;
    } else {
      failure.backupError = (error as Error).message;
    }
  }
}

function reportOpenFailure(failure: DatabaseOpenFailure): void {
  if (existsSync(failure.dbPath)) preserveDatabase(failure);
  console.error('[DatabaseService] SQLite history unavailable', failure);
  if ('dialog' in electron && electron.dialog?.showErrorBox) {
    const details = [
      failure.dbPath,
      failure.message,
      failure.backupPath && `Backup: ${failure.backupPath}`,
      failure.backupError && `Backup failed: ${failure.backupError}`,
    ]
      .filter(Boolean)
      .join('\n');
    try {
      electron.dialog.showErrorBox('Unable to open local history', details);
    } catch (error) {
      console.error('[DatabaseService] Could not display database error', error);
    }
  }
}

function displayEventsAffectAppProtocol(events: readonly RunEventDB[]): boolean {
  return events.some((record) => {
    try {
      const event = JSON.parse(record.event_json) as Record<string, unknown>;
      return Boolean(
        event.contextPack ||
        event.tokenUsage ||
        event.kind === 'approval' ||
        event.eventType === 'run:start' ||
        event.eventType === 'run:complete' ||
        event.eventType === 'run:cancelled'
      );
      // Malformed display event cannot invalidate app-protocol views.
    } catch {
      return false;
    }
  });
}

function runtimeEventsAffectAppProtocol(events: readonly RunEventDB[]): boolean {
  return events.some((record) => {
    try {
      const type = (JSON.parse(record.event_json) as { type?: unknown }).type;
      return (
        type === 'turn.start' ||
        type === 'turn.started' ||
        type === 'turn.completed' ||
        type === 'turn.failed' ||
        type === 'turn.error'
      );
      // Malformed runtime event cannot invalidate app-protocol views.
    } catch {
      return false;
    }
  });
}

function invalidateThreadData(sessionId: string): void {
  emitAppProtocolInvalidation({ kind: 'thread-data', sessionId });
}

export class DatabaseService implements DatabaseHelperContext {
  backend: DatabaseBackend = 'sqlite';
  openFailure: DatabaseOpenFailure | null = null;
  private db: SQLiteDatabase | null = null;
  private initPromise: Promise<void> | null = null;
  fileBackend = new FileBackend();
  private reviewUnavailableWarned = new Set<string>();

  warnReviewUnavailable(method: string): void {
    if (this.reviewUnavailableWarned.has(method)) return;
    this.reviewUnavailableWarned.add(method);
    console.warn(
      `[DatabaseService] ${method}: review persistence is unavailable on the file backend ` +
        '(better-sqlite3 failed to load). Review data will NOT be saved.'
    );
  }

  private async init(): Promise<void> {
    let Database: OpenDatabase;
    try {
      Database = (await import('better-sqlite3')).default;
      // better-sqlite3 loads its native binding on first construction.
      new Database(':memory:').close();
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (
        code !== 'MODULE_NOT_FOUND' &&
        code !== 'ERR_MODULE_NOT_FOUND' &&
        code !== 'ERR_DLOPEN_FAILED'
      ) {
        throw err;
      }
      this.fileBackend.init();
      this.backend = 'file';
      console.warn(
        '[DatabaseService] better-sqlite3 unavailable, using file fallback:',
        (err as Error).message
      );
      return;
    }

    // Only a legacy SQLite caller needs the schema and its migration history.
    const { initializeSchema } = await import('./database-schema');
    const userData = electron.app.getPath('userData');
    const canonicalPath = path.join(userData, 'oria.db');
    const legacyPath = path.join(userData, 'new-cc.db');
    let dbPath = canonicalPath;
    let db: SQLiteDatabase | undefined;
    let initializingSchema = false;
    try {
      mkdirSync(userData, { recursive: true });
      let checked = false;
      if (
        !lstatSync(canonicalPath, { throwIfNoEntry: false }) &&
        lstatSync(legacyPath, { throwIfNoEntry: false })?.isFile()
      ) {
        dbPath = legacyPath;
        try {
          checkExistingDatabase(Database, legacyPath, 0);
          checked = true;
          flushLegacyDatabase(Database, legacyPath);
          if (!lstatSync(canonicalPath, { throwIfNoEntry: false })) {
            renameSync(legacyPath, canonicalPath);
            removeEmptyLegacySidecars(legacyPath);
          } else {
            checked = false;
          }
          dbPath = canonicalPath;
        } catch (error) {
          const { code } = error as NodeJS.ErrnoException;
          if (
            !/^(?:SQLITE_(?:BUSY|LOCKED|PERM|READONLY|CANTOPEN)(?:_.*)?|EBUSY|EACCES|EPERM|EROFS)$/.test(
              code ?? ''
            )
          ) {
            throw error;
          }
          console.warn('[DatabaseService] Could not migrate to oria.db; using new-cc.db:', error);
        }
      }
      const existing = Boolean(lstatSync(dbPath, { throwIfNoEntry: false }));
      if (existing && !checked) checkExistingDatabase(Database, dbPath);
      db = new Database(dbPath, { fileMustExist: existing });
      if (!existing) checkIntegrity(db);
      initializingSchema = true;
      initializeSchema(db);
      this.db = db;
      console.log('[DatabaseService] SQLite backend initialized');
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException;
      const corrupt = code?.startsWith('SQLITE_CORRUPT') || code === 'SQLITE_NOTADB';
      try {
        if (!initializingSchema || corrupt) {
          this.openFailure = {
            kind: corrupt ? 'corrupt' : 'open-failed',
            dbPath,
            code,
            message,
          };
          reportOpenFailure(this.openFailure);
        }
      } finally {
        db?.close();
      }
      throw error;
    }
  }

  async ready(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = electron.app.whenReady().then(() => this.init());
    }
    await this.initPromise;
  }

  persistFileBackend(): void {
    if (this.backend !== 'file') return;
    this.fileBackend.persist();
  }

  async ensureReady(): Promise<void> {
    await this.ready();
    if (this.backend === 'sqlite' && !this.db) {
      throw new Error(
        'Database not initialized yet: SQLite backend is not available. Please check if better-sqlite3 is properly installed.'
      );
    }
  }

  sqlite(): SQLiteDatabase {
    if (!this.db) {
      throw new Error(
        'Database not initialized yet: Cannot access SQLite database. Please ensure the database initialization has completed.'
      );
    }
    return this.db;
  }

  // ─── Session operations (delegated) ───

  async getAllSessions(): Promise<ChatSessionDB[]> {
    return sessions.getAllSessions(this);
  }

  async getArchivedSessions(): Promise<ChatSessionDB[]> {
    return sessions.getArchivedSessions(this);
  }

  async getSessionById(sessionId: string): Promise<ChatSessionDB | undefined> {
    return sessions.getSessionById(this, sessionId);
  }

  async getSessionTreeIds(sessionId: string): Promise<string[]> {
    return sessions.getSessionTreeIds(this, sessionId);
  }

  async createSession(session: Omit<ChatSessionDB, 'updated_at'>): Promise<void> {
    await sessions.createSession(this, session);
    invalidateThreadData(session.id);
  }

  async updateSession(sessionId: string, updates: Partial<ChatSessionDB>): Promise<void> {
    await sessions.updateSession(this, sessionId, updates);
    invalidateThreadData(sessionId);
  }

  async setSessionGoal(
    sessionId: string,
    patch: Partial<Pick<ChatSessionDB, 'goal_objective' | 'goal_status' | 'goal_token_budget'>>
  ): Promise<ChatSessionDB | undefined> {
    const result = await sessions.setSessionGoal(this, sessionId, patch);
    if (result) invalidateThreadData(sessionId);
    return result;
  }

  async clearSessionGoal(sessionId: string): Promise<boolean> {
    const result = await sessions.clearSessionGoal(this, sessionId);
    if (result) invalidateThreadData(sessionId);
    return result;
  }

  async recordSessionGoalUsage(
    sessionId: string,
    inputTokens: number,
    outputTokens: number,
    elapsedMs: number
  ): Promise<ChatSessionDB | undefined> {
    const result = await sessions.recordSessionGoalUsage(
      this,
      sessionId,
      inputTokens,
      outputTokens,
      elapsedMs
    );
    if (result) invalidateThreadData(sessionId);
    return result;
  }

  async archiveSession(sessionId: string): Promise<void> {
    await sessions.archiveSession(this, sessionId);
    invalidateThreadData(sessionId);
  }

  async unarchiveSession(sessionId: string): Promise<void> {
    await sessions.unarchiveSession(this, sessionId);
    invalidateThreadData(sessionId);
  }

  async deleteSession(sessionId: string): Promise<void> {
    await sessions.deleteSession(this, sessionId);
    invalidateThreadData(sessionId);
  }

  async upsertSubAgentTask(task: SubAgentTaskDB): Promise<void> {
    await subagents.upsertSubAgentTask(this, task);
    if (task.parent_session_id) invalidateThreadData(task.parent_session_id);
  }

  async getSubAgentTasksByParentSession(parentSessionId: string): Promise<SubAgentTaskDB[]> {
    return subagents.getSubAgentTasksByParentSession(this, parentSessionId);
  }

  async hasSessions(): Promise<boolean> {
    return sessions.hasSessions(this);
  }

  // ─── Durable thread composer and queue state (delegated) ───

  async setThreadPinned(threadId: string, pinned: boolean): Promise<void> {
    await threadState.setThreadPinned(this, threadId, pinned);
    invalidateThreadData(threadId);
  }

  async getThreadComposerState(threadId: string): Promise<ThreadComposerStateDB | undefined> {
    return threadState.getThreadComposerState(this, threadId);
  }

  async putThreadComposerState(
    input: Omit<ThreadComposerStateDB, 'revision' | 'updated_at'> & { expectedRevision: number }
  ): Promise<ThreadComposerStateDB> {
    const result = await threadState.putThreadComposerState(this, input);
    invalidateThreadData(input.thread_id);
    return result;
  }

  async listThreadTurnQueue(threadId: string): Promise<ThreadTurnQueueDB[]> {
    return threadState.listThreadTurnQueue(this, threadId);
  }

  async enqueueThreadTurn(
    input: Omit<ThreadTurnQueueDB, 'position' | 'status' | 'created_at' | 'updated_at'>
  ): Promise<ThreadTurnQueueDB> {
    const result = await threadState.enqueueThreadTurn(this, input);
    invalidateThreadData(input.thread_id);
    return result;
  }

  async moveThreadTurn(threadId: string, turnId: string, direction: 'up' | 'down'): Promise<void> {
    await threadState.moveThreadTurn(this, threadId, turnId, direction);
    invalidateThreadData(threadId);
  }

  async removeThreadTurn(threadId: string, turnId: string): Promise<void> {
    await threadState.removeThreadTurn(this, threadId, turnId);
    invalidateThreadData(threadId);
  }

  async claimNextThreadTurn(threadId: string): Promise<ThreadTurnQueueDB | null> {
    const result = await threadState.claimNextThreadTurn(this, threadId);
    if (result) invalidateThreadData(threadId);
    return result;
  }

  async releaseThreadTurnClaim(threadId: string, turnId: string): Promise<void> {
    await threadState.releaseThreadTurnClaim(this, threadId, turnId);
    invalidateThreadData(threadId);
  }

  async acknowledgeThreadTurnClaim(threadId: string, turnId: string): Promise<void> {
    await threadState.acknowledgeThreadTurnClaim(this, threadId, turnId);
    invalidateThreadData(threadId);
  }

  async recoverDispatchingThreadTurns(): Promise<number> {
    return threadState.recoverDispatchingThreadTurns(this);
  }

  // ─── Message operations (delegated) ───

  async getMessagesBySessionId(sessionId: string): Promise<ChatMessageDB[]> {
    return sessions.getMessagesBySessionId(this, sessionId);
  }

  async getMessagesPage(
    sessionId: string,
    limit?: number,
    before?: string
  ): Promise<sessions.MessagesPageResult> {
    return sessions.getMessagesPage(this, { sessionId, limit, before });
  }

  async createMessage(message: Omit<ChatMessageDB, 'timestamp'>): Promise<void> {
    return sessions.createMessage(this, message);
  }

  async deleteMessage(messageId: string): Promise<void> {
    return sessions.deleteMessage(this, messageId);
  }

  async deleteMessageForSession(sessionId: string, messageId: string): Promise<boolean> {
    return sessions.deleteMessageForSession(this, sessionId, messageId);
  }

  async updateMessage(messageId: string, content: string): Promise<void> {
    return sessions.updateMessage(this, messageId, content);
  }

  async updateMessageForSession(
    sessionId: string,
    messageId: string,
    content: string
  ): Promise<boolean> {
    return sessions.updateMessageForSession(this, sessionId, messageId, content);
  }

  async updateMessagePlanSteps(messageId: string, planSteps?: string): Promise<void> {
    return sessions.updateMessagePlanSteps(this, messageId, planSteps);
  }

  async updateMessagePlanStepsForSession(
    sessionId: string,
    messageId: string,
    planSteps?: string
  ): Promise<boolean> {
    return sessions.updateMessagePlanStepsForSession(this, sessionId, messageId, planSteps);
  }

  // ─── Run events (delegated) ───

  async getRunEventsBySessionId(
    sessionId: string,
    limit = sessions.MAX_PERSISTED_EVENTS_PER_SESSION
  ): Promise<RunEventDB[]> {
    return sessions.getRunEventsBySessionId(this, sessionId, limit);
  }

  async getRuntimeEventsBySessionId(
    sessionId: string,
    limit = sessions.MAX_PERSISTED_EVENTS_PER_SESSION
  ): Promise<RunEventDB[]> {
    return sessions.getRuntimeEventsBySessionId(this, sessionId, limit);
  }

  async replaceRunEvents(
    sessionId: string,
    events: Array<Omit<RunEventDB, 'session_id' | 'created_at'> & { created_at?: string }>
  ): Promise<void> {
    await sessions.replaceRunEvents(this, sessionId, events);
    invalidateThreadData(sessionId);
  }

  async appendRunEvents(sessionId: string, events: readonly RunEventDB[]): Promise<void> {
    const affectsProtocol = displayEventsAffectAppProtocol(events);
    await sessions.appendRunEvents(this, sessionId, events);
    if (affectsProtocol) invalidateThreadData(sessionId);
  }

  async appendRuntimeEvents(sessionId: string, events: readonly RunEventDB[]): Promise<void> {
    const affectsProtocol = runtimeEventsAffectAppProtocol(events);
    await sessions.appendRuntimeEvents(this, sessionId, events);
    if (affectsProtocol) invalidateThreadData(sessionId);
  }

  // ─── Thread todos (delegated) ───

  async getThreadTodos(threadId: string): Promise<ThreadTodoDB | undefined> {
    return sessions.getThreadTodos(this, threadId);
  }

  async upsertThreadTodos(threadId: string, todosJson: string, updatedAt: string): Promise<void> {
    return sessions.upsertThreadTodos(this, threadId, todosJson, updatedAt);
  }

  // ─── Context summaries (delegated) ───

  async getContextSummariesBySessionId(sessionId: string, limit = 4): Promise<ContextSummaryDB[]> {
    return sessions.getContextSummariesBySessionId(this, sessionId, limit);
  }

  async getContextSummaryForRange(
    sessionId: string,
    rangeStartMessageId: string,
    rangeEndMessageId: string
  ): Promise<ContextSummaryDB | undefined> {
    return sessions.getContextSummaryForRange(
      this,
      sessionId,
      rangeStartMessageId,
      rangeEndMessageId
    );
  }

  async createContextSummary(
    summary: Omit<ContextSummaryDB, 'created_at'> & { created_at?: string }
  ): Promise<ContextSummaryDB> {
    return sessions.createContextSummary(this, summary);
  }

  // ─── Tool digests (delegated) ───

  async getToolDigestsBySessionId(sessionId: string, limit = 8): Promise<ToolDigestDB[]> {
    return sessions.getToolDigestsBySessionId(this, sessionId, limit);
  }

  async createToolDigest(
    digest: Omit<ToolDigestDB, 'created_at'> & { created_at?: string }
  ): Promise<ToolDigestDB> {
    return sessions.createToolDigest(this, digest);
  }

  // ─── Project operations (delegated) ───

  async getAllProjects(): Promise<ProjectDB[]> {
    return projects.getAllProjects(this);
  }

  async getProjectByRootPath(rootPath: string): Promise<ProjectDB | undefined> {
    return projects.getProjectByRootPath(this, rootPath);
  }

  async createProject(project: {
    id: string;
    name: string;
    rootPath: string;
    description?: string;
  }): Promise<ProjectDB> {
    return projects.createProject(this, project);
  }

  async touchProject(projectId: string): Promise<void> {
    return projects.touchProject(this, projectId);
  }

  async deleteProject(projectId: string): Promise<void> {
    return projects.deleteProject(this, projectId);
  }

  // ─── Terminal sessions (delegated) ───

  async createTerminalSession(session: {
    id: string;
    taskSessionId: string;
    workspaceRoot: string;
    name: string;
    cwd: string;
    shell: string;
    createdAt: string;
  }): Promise<TerminalSessionDB> {
    return projects.createTerminalSession(this, session);
  }

  async deleteTerminalSession(sessionId: string): Promise<void> {
    return projects.deleteTerminalSession(this, sessionId);
  }

  async renameTerminalSession(sessionId: string, name: string): Promise<void> {
    return projects.renameTerminalSession(this, sessionId, name);
  }

  async listTerminalSessions(taskSessionId?: string): Promise<TerminalSessionDB[]> {
    return projects.listTerminalSessions(this, taskSessionId);
  }

  // ─── Plugin audit (delegated) ───

  async recordPluginExecutionAudit(audit: PluginExecutionAuditDB): Promise<PluginExecutionAuditDB> {
    return projects.recordPluginExecutionAudit(this, audit);
  }

  async listPluginExecutionAudit(limit = 100): Promise<PluginExecutionAuditDB[]> {
    return projects.listPluginExecutionAudit(this, limit);
  }

  async clearPluginExecutionAudit(): Promise<void> {
    return projects.clearPluginExecutionAudit(this);
  }

  // ─── Unified permission grants and decision audit ───

  async createPermissionGrant(grant: PermissionGrant): Promise<PermissionGrant> {
    return executionPolicy.createPermissionGrant(this, grant);
  }

  async listPermissionGrants(): Promise<PermissionGrant[]> {
    return executionPolicy.listPermissionGrants(this);
  }

  async revokePermissionGrant(id: string, revokedAt?: string): Promise<PermissionGrant | null> {
    return executionPolicy.revokePermissionGrant(this, id, revokedAt);
  }

  async matchPermissionGrant(request: PermissionRequest): Promise<PermissionGrant | null> {
    return executionPolicy.matchPermissionGrant(this, request);
  }

  async recordPermissionDecisionAudit(
    audit: PermissionDecisionAudit
  ): Promise<PermissionDecisionAudit> {
    return executionPolicy.recordPermissionDecisionAudit(this, audit);
  }

  // ─── Review (delegated) ───

  async createReviewSession(session: {
    id: string;
    title?: string;
    scopeDescription?: string;
    modelId?: string;
    status: string;
    totalFindings: number;
    fixedFindings: number;
    createdAt: string;
  }): Promise<void> {
    return projects.createReviewSession(this, session);
  }

  async updateReviewSession(session: {
    id: string;
    status: string;
    totalFindings: number;
    fixedFindings: number;
  }): Promise<void> {
    return projects.updateReviewSession(this, session);
  }

  async listReviewSessions() {
    return projects.listReviewSessions(this);
  }

  async addReviewFinding(finding: {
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
  }): Promise<void> {
    return projects.addReviewFinding(this, finding);
  }

  async getReviewFindings(sessionId: string) {
    return projects.getReviewFindings(this, sessionId);
  }

  async listReviewSessionsInternal(limit: number) {
    return projects.listReviewSessionsInternal(this, limit);
  }

  async deleteReviewSession(sessionId: string): Promise<void> {
    return projects.deleteReviewSession(this, sessionId);
  }

  async updateFindingStatus(findingId: string, status: string): Promise<void> {
    return projects.updateFindingStatus(this, findingId, status);
  }

  // ─── Lifecycle ───

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}

export const databaseService = new DatabaseService();
