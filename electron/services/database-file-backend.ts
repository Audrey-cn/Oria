/**
 * File-backed (JSON) database store.
 *
 * When better-sqlite3 is unavailable the service falls back to an in-memory
 * Map collection persisted to a JSON file on disk.  This module encapsulates
 * all that logic — loading, saving, and the in-memory maps — so the main
 * DatabaseService class can stay focused on the public API.
 */

import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import type {
  ChatSessionDB,
  ChatMessageDB,
  ProjectDB,
  ContextSummaryDB,
  ToolDigestDB,
  RunEventDB,
  TerminalSessionDB,
  PluginExecutionAuditDB,
  PermissionGrantDB,
  PermissionDecisionAuditDB,
  SubAgentTaskDB,
  ThreadTodoDB,
  ThreadComposerStateDB,
  ThreadTurnQueueDB,
  DatabaseFileStore,
} from './database-types';

// ---------------------------------------------------------------------------
// In-memory store
// ---------------------------------------------------------------------------

export class FileBackend {
  /** Path to the JSON file on disk. */
  private storePath = '';

  // ---- per-entity maps ----
  readonly sessions = new Map<string, ChatSessionDB>();
  readonly subAgentTasks = new Map<string, SubAgentTaskDB>();
  readonly messages = new Map<string, ChatMessageDB[]>();
  readonly projects = new Map<string, ProjectDB>();
  readonly contextSummaries = new Map<string, ContextSummaryDB[]>();
  readonly toolDigests = new Map<string, ToolDigestDB[]>();
  readonly runEvents = new Map<string, RunEventDB[]>();
  readonly runtimeEvents = new Map<string, RunEventDB[]>();
  readonly terminalSessions = new Map<string, TerminalSessionDB>();
  readonly pluginExecutionAudit = new Map<string, PluginExecutionAuditDB>();
  readonly permissionGrants = new Map<string, PermissionGrantDB>();
  readonly permissionDecisionAudit = new Map<string, PermissionDecisionAuditDB>();
  readonly threadTodos = new Map<string, ThreadTodoDB>();
  readonly threadComposerStates = new Map<string, ThreadComposerStateDB>();
  readonly threadTurnQueue = new Map<string, ThreadTurnQueueDB>();

  // -----------------------------------------------------------------------
  // Initialisation
  // -----------------------------------------------------------------------

  /** Set up the JSON store path and populate maps from disk (or start fresh). */
  init(): void {
    const userDataPath = app.getPath('userData');
    fs.mkdirSync(userDataPath, { recursive: true });
    this.storePath = path.join(userDataPath, 'oria-store.json');
    const legacyPath = path.join(userDataPath, 'new-cc-store.json');
    if (
      !fs.lstatSync(this.storePath, { throwIfNoEntry: false }) &&
      fs.lstatSync(legacyPath, { throwIfNoEntry: false })?.isFile()
    ) {
      try {
        fs.renameSync(legacyPath, this.storePath);
      } catch (error) {
        if (!fs.existsSync(this.storePath)) {
          console.warn(
            '[FileBackend] Could not rename the legacy store; using it in place:',
            error
          );
          this.storePath = legacyPath;
        }
      }
    }

    if (!fs.existsSync(this.storePath)) {
      this.persist();
      return;
    }

    try {
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const data = JSON.parse(raw) as Partial<DatabaseFileStore>;

      this.sessions.clear();
      for (const s of data.sessions ?? []) {
        if (!s.session_kind) s.session_kind = s.id.startsWith('subagent-') ? 'subagent' : 'root';
        this.sessions.set(s.id, s);
      }

      this.subAgentTasks.clear();
      for (const task of data.subAgentTasks ?? []) {
        this.subAgentTasks.set(task.id, task);
      }

      this.messages.clear();
      for (const m of data.messages ?? []) {
        const list = this.messages.get(m.session_id) ?? [];
        list.push(m);
        this.messages.set(m.session_id, list);
      }

      this.projects.clear();
      for (const p of data.projects ?? []) {
        this.projects.set(p.id, p);
      }

      this.contextSummaries.clear();
      for (const cs of data.contextSummaries ?? []) {
        const list = this.contextSummaries.get(cs.session_id) ?? [];
        list.push(cs);
        this.contextSummaries.set(cs.session_id, list);
      }

      this.toolDigests.clear();
      for (const td of data.toolDigests ?? []) {
        const list = this.toolDigests.get(td.session_id) ?? [];
        list.push(td);
        this.toolDigests.set(td.session_id, list);
      }

      this.runEvents.clear();
      for (const re of data.runEvents ?? []) {
        const list = this.runEvents.get(re.session_id) ?? [];
        list.push(re);
        this.runEvents.set(re.session_id, list);
      }

      this.runtimeEvents.clear();
      for (const re of data.runtimeEvents ?? []) {
        const list = this.runtimeEvents.get(re.session_id) ?? [];
        list.push(re);
        this.runtimeEvents.set(re.session_id, list);
      }
      const recoveredRuntimeTurns = this.reconcileInterruptedRuntimeTurns();

      this.terminalSessions.clear();
      for (const ts of data.terminalSessions ?? []) {
        this.terminalSessions.set(ts.id, ts);
      }

      this.pluginExecutionAudit.clear();
      for (const audit of data.pluginExecutionAudit ?? []) {
        this.pluginExecutionAudit.set(audit.id, audit);
      }

      this.permissionGrants.clear();
      for (const grant of data.permissionGrants ?? []) {
        this.permissionGrants.set(grant.id, grant);
      }

      this.permissionDecisionAudit.clear();
      for (const audit of data.permissionDecisionAudit ?? []) {
        this.permissionDecisionAudit.set(audit.id, audit);
      }

      this.threadTodos.clear();
      for (const todo of data.threadTodos ?? []) {
        this.threadTodos.set(todo.thread_id, todo);
      }

      this.threadComposerStates.clear();
      for (const composer of data.threadComposerStates ?? []) {
        this.threadComposerStates.set(composer.thread_id, composer);
      }

      this.threadTurnQueue.clear();
      for (const turn of data.threadTurnQueue ?? []) {
        this.threadTurnQueue.set(turn.id, turn);
      }
      if (recoveredRuntimeTurns > 0) this.persist();
    } catch (err) {
      const backupPath = `${this.storePath}.corrupt-${Date.now()}`;
      fs.renameSync(this.storePath, backupPath);
      this.sessions.clear();
      this.subAgentTasks.clear();
      this.messages.clear();
      this.projects.clear();
      this.contextSummaries.clear();
      this.toolDigests.clear();
      this.runEvents.clear();
      this.runtimeEvents.clear();
      this.terminalSessions.clear();
      this.pluginExecutionAudit.clear();
      this.permissionGrants.clear();
      this.permissionDecisionAudit.clear();
      this.threadTodos.clear();
      this.threadComposerStates.clear();
      this.threadTurnQueue.clear();
      this.persist();
      console.warn('[FileBackend] Store was corrupt and has been reset:', (err as Error).message);
    }
  }

  private reconcileInterruptedRuntimeTurns(): number {
    const now = new Date().toISOString();
    let count = 0;
    for (const [sessionId, rows] of this.runtimeEvents) {
      const started = new Set<string>();
      const terminal = new Set<string>();
      for (const row of rows) {
        try {
          const event = JSON.parse(row.event_json) as { type?: string; turnId?: string };
          if (!event.turnId) continue;
          if (event.type === 'turn.start' || event.type === 'turn.started')
            started.add(event.turnId);
          if (
            event.type === 'turn.completed' ||
            event.type === 'turn.failed' ||
            event.type === 'turn.error'
          ) {
            terminal.add(event.turnId);
          }
        } catch {
          // Invalid legacy rows cannot establish lifecycle evidence.
        }
      }
      for (const turnId of started) {
        if (terminal.has(turnId)) continue;
        const id = `runtime:startup-interrupted:${sessionId}:${turnId}`;
        if (rows.some((row) => row.id === id)) continue;
        rows.push({
          id,
          session_id: sessionId,
          event_json: JSON.stringify({
            type: 'turn.completed',
            turnId,
            at: now,
            stopReason: 'interrupted',
          }),
          timestamp: now,
          created_at: now,
        });
        count += 1;
      }
    }
    return count;
  }

  // -----------------------------------------------------------------------
  // Persist
  // -----------------------------------------------------------------------

  /** Serialise all maps to disk (atomic via rename). */
  persist(): void {
    if (!this.storePath) {
      const userDataPath = app.getPath('userData');
      fs.mkdirSync(userDataPath, { recursive: true });
      this.storePath = path.join(userDataPath, 'oria-store.json');
    }

    const data: DatabaseFileStore = {
      sessions: Array.from(this.sessions.values()),
      subAgentTasks: Array.from(this.subAgentTasks.values()),
      messages: Array.from(this.messages.values()).flat(),
      projects: Array.from(this.projects.values()),
      contextSummaries: Array.from(this.contextSummaries.values()).flat(),
      toolDigests: Array.from(this.toolDigests.values()).flat(),
      runEvents: Array.from(this.runEvents.values()).flat(),
      runtimeEvents: Array.from(this.runtimeEvents.values()).flat(),
      terminalSessions: Array.from(this.terminalSessions.values()),
      pluginExecutionAudit: Array.from(this.pluginExecutionAudit.values()),
      permissionGrants: Array.from(this.permissionGrants.values()),
      permissionDecisionAudit: Array.from(this.permissionDecisionAudit.values()),
      threadTodos: Array.from(this.threadTodos.values()),
      threadComposerStates: Array.from(this.threadComposerStates.values()),
      threadTurnQueue: Array.from(this.threadTurnQueue.values()),
    };
    const tempPath = `${this.storePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tempPath, this.storePath);
  }
}
