import { ipcMain } from 'electron';
import { databaseService } from '../services/database';
import type { WorktreeTaskCoordinator } from '../modules/worktree/task-coordinator';
import { getDefaultWorktreeTaskCoordinator } from '../modules/worktree/task-default';
import { windowRegistryService } from '../modules/window-registry';
import { validateInput } from '../shared/ipc-validation';
import { z } from 'zod';

interface DatabaseIpcEvent {
  sender: {
    id: number;
    isDestroyed?: () => boolean;
  };
}

const sessionIdSchema = z.string();

const createSessionSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    description: z.string(),
    mode: z.string(),
    projectId: z.string().optional(),
    workspaceRoot: z.string().optional(),
    workspaceKind: z.enum(['project', 'projectless']).optional(),
    worktreeBindingId: z.string().uuid().optional(),
    kind: z.enum(['root', 'subagent']).optional(),
    parentSessionId: z.string().optional(),
  })
  .superRefine((session, context) => {
    if (!session.worktreeBindingId) return;
    if (session.workspaceKind !== 'project') {
      context.addIssue({
        code: 'custom',
        path: ['workspaceKind'],
        message: 'A worktree binding requires a project workspace.',
      });
    }
    if (!session.projectId) {
      context.addIssue({
        code: 'custom',
        path: ['projectId'],
        message: 'A worktree binding requires a persisted project.',
      });
    }
    if (!session.workspaceRoot) {
      context.addIssue({
        code: 'custom',
        path: ['workspaceRoot'],
        message: 'A worktree binding requires a persisted workspace root.',
      });
    }
    if (session.kind === 'subagent' || session.id.startsWith('subagent-')) {
      context.addIssue({
        code: 'custom',
        path: ['worktreeBindingId'],
        message: 'A subagent cannot own a worktree binding.',
      });
    }
  });

const updateSessionSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  mode: z.string().optional(),
  projectId: z.string().nullable().optional(),
  workspaceRoot: z.string().nullable().optional(),
  workspaceKind: z.enum(['project', 'projectless']).optional(),
  kind: z.enum(['root', 'subagent']).optional(),
  parentSessionId: z.string().nullable().optional(),
  archivedAt: z.string().nullable().optional(),
});

const createMessageSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  tool_call: z.string().optional(),
  plan_steps: z.string().optional(),
  source: z.string().optional(),
});

const runEventSchema = z.object({
  id: z.string(),
  event_json: z.string(),
  timestamp: z.string(),
  created_at: z.string().optional(),
});

const createProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  rootPath: z.string(),
  description: z.string().optional(),
});

function assertMainWindowAuthorized(event: DatabaseIpcEvent): void {
  if (
    event.sender.isDestroyed?.() === true ||
    windowRegistryService.getByWebContentsId(event.sender.id)?.type !== 'main'
  ) {
    throw new Error('Main window access required.');
  }
}

function assertSessionAuthorized(event: DatabaseIpcEvent, sessionId: string): void {
  if (
    event.sender.isDestroyed?.() === true ||
    !windowRegistryService.isSessionAuthorized(event.sender.id, sessionId)
  ) {
    throw new Error('Unauthorized session access.');
  }
}

async function assertMessageAuthorized(
  event: DatabaseIpcEvent,
  messageId: string
): Promise<string | null> {
  const senderWindow = windowRegistryService.getByWebContentsId(event.sender.id);
  if (event.sender.isDestroyed?.() === true || !senderWindow) {
    throw new Error('Unauthorized session access.');
  }
  if (senderWindow.type === 'main') return null;

  const sessionId = senderWindow.sessionId;
  if (!sessionId) throw new Error('Unauthorized session access.');
  assertSessionAuthorized(event, sessionId);
  const messages = await databaseService.getMessagesBySessionId(sessionId);
  assertSessionAuthorized(event, sessionId);
  if (!messages.some((message) => message.id === messageId)) {
    throw new Error('Unauthorized session access.');
  }
  return sessionId;
}

function hasManagedWorktreeBinding(
  session:
    | {
        id: string;
        worktree_binding_id?: string | null;
        session_kind?: string | null;
      }
    | undefined
): boolean {
  return Boolean(session?.worktree_binding_id);
}

function changesManagedSessionOwnership(
  session: {
    id: string;
    project_id?: string | null;
    workspace_root?: string | null;
    workspace_kind?: string | null;
    session_kind?: string | null;
    parent_session_id?: string | null;
  },
  updates: z.infer<typeof updateSessionSchema>
): boolean {
  const currentKind =
    session.session_kind ?? (session.id.startsWith('subagent-') ? 'subagent' : 'root');
  return (
    (updates.projectId !== undefined && updates.projectId !== (session.project_id ?? null)) ||
    (updates.workspaceRoot !== undefined &&
      updates.workspaceRoot !== (session.workspace_root ?? null)) ||
    (updates.workspaceKind !== undefined && updates.workspaceKind !== session.workspace_kind) ||
    (updates.kind !== undefined && updates.kind !== currentKind) ||
    (updates.parentSessionId !== undefined &&
      updates.parentSessionId !== (session.parent_session_id ?? null))
  );
}

export function registerDatabaseIpcHandlers(
  worktreeTasks: Pick<
    WorktreeTaskCoordinator,
    'persistSessionWithClaim'
  > = getDefaultWorktreeTaskCoordinator(),
  deletionLifecycle: SessionTreeDeletionLifecycle = productionSessionTreeDeletionLifecycle
): void {
  ipcMain.handle('database:get-all-sessions', async (event) => {
    assertMainWindowAuthorized(event);
    return databaseService.getAllSessions();
  });

  ipcMain.handle('database:get-archived-sessions', async (event) => {
    assertMainWindowAuthorized(event);
    return databaseService.getArchivedSessions();
  });

  ipcMain.handle('database:get-session-by-id', async (event, sessionId: string) => {
    const check = validateInput(sessionIdSchema, sessionId);
    if (!check.ok) return check;
    assertSessionAuthorized(event, sessionId);
    return databaseService.getSessionById(sessionId);
  });

  ipcMain.handle(
    'database:create-session',
    async (
      event,
      session: {
        id: string;
        title: string;
        description: string;
        mode: string;
        projectId?: string;
        workspaceRoot?: string;
        workspaceKind?: 'project' | 'projectless';
        worktreeBindingId?: string;
        kind?: 'root' | 'subagent';
        parentSessionId?: string;
      }
    ) => {
      assertMainWindowAuthorized(event);
      const check = validateInput(createSessionSchema, session);
      if (!check.ok) return check;
      const persist = () =>
        databaseService.createSession({
          id: session.id,
          title: session.title,
          description: session.description,
          mode: session.mode,
          project_id: session.projectId,
          workspace_root: session.workspaceRoot,
          workspace_kind: session.workspaceKind,
          worktree_binding_id: session.worktreeBindingId,
          session_kind: session.kind,
          parent_session_id: session.parentSessionId,
        });
      if (session.worktreeBindingId && session.projectId && session.workspaceRoot) {
        try {
          const result = await worktreeTasks.persistSessionWithClaim(
            {
              sessionId: session.id,
              projectId: session.projectId,
              bindingId: session.worktreeBindingId,
              workspaceRoot: session.workspaceRoot,
            },
            persist
          );
          return result.ok ? true : result;
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : 'Worktree claim validation failed.',
          };
        }
      }
      await persist();
      return true;
    }
  );

  ipcMain.handle(
    'database:update-session',
    async (
      event,
      sessionId: string,
      updates: {
        title?: string;
        description?: string;
        mode?: string;
        projectId?: string | null;
        workspaceRoot?: string | null;
        workspaceKind?: 'project' | 'projectless';
        kind?: 'root' | 'subagent';
        parentSessionId?: string | null;
        archivedAt?: string | null;
      }
    ) => {
      const idCheck = validateInput(sessionIdSchema, sessionId);
      if (!idCheck.ok) return idCheck;
      assertSessionAuthorized(event, sessionId);
      const updatesCheck = validateInput(updateSessionSchema, updates);
      if (!updatesCheck.ok) return updatesCheck;
      const validatedUpdates = updatesCheck.data;
      const existing = await databaseService.getSessionById(sessionId);
      assertSessionAuthorized(event, sessionId);
      if (existing && changesManagedSessionOwnership(existing, validatedUpdates)) {
        throw new Error(
          hasManagedWorktreeBinding(existing)
            ? 'Managed worktree session ownership cannot be changed through database IPC.'
            : 'Session workspace ownership cannot be changed through database IPC.'
        );
      }
      await databaseService.updateSession(sessionId, {
        title: validatedUpdates.title,
        description: validatedUpdates.description,
        mode: validatedUpdates.mode,
        project_id: validatedUpdates.projectId,
        workspace_root: validatedUpdates.workspaceRoot,
        workspace_kind: validatedUpdates.workspaceKind,
        session_kind: validatedUpdates.kind,
        parent_session_id: validatedUpdates.parentSessionId,
        archived_at: validatedUpdates.archivedAt,
      });
      return true;
    }
  );

  ipcMain.handle('database:delete-session', async (event, sessionId: string) => {
    const check = validateInput(sessionIdSchema, sessionId);
    if (!check.ok) return check;
    assertSessionAuthorized(event, sessionId);
    const existing = await databaseService.getSessionById(sessionId);
    assertSessionAuthorized(event, sessionId);
    if (hasManagedWorktreeBinding(existing)) {
      throw new Error('Managed worktree sessions must be deleted through the worktree task API.');
    }
    const sessionIds = await databaseService.getSessionTreeIds(sessionId);
    const cancellation = await deletionLifecycle.cancelSessionTree(sessionId, sessionIds);
    if (!cancellation.ok) {
      throw new Error(cancellation.error || 'Session tree cancellation was not acknowledged.');
    }
    const terminalStop = await deletionLifecycle.stopTaskTerminals(sessionIds);
    if (!terminalStop.ok) {
      throw new Error(terminalStop.error || 'Terminal shutdown was not acknowledged.');
    }
    await databaseService.deleteSession(sessionId);
    return true;
  });

  ipcMain.handle('database:archive-session', async (event, sessionId: string) => {
    const check = validateInput(sessionIdSchema, sessionId);
    if (!check.ok) return check;
    assertSessionAuthorized(event, sessionId);
    await databaseService.archiveSession(sessionId);
    return true;
  });

  ipcMain.handle('database:unarchive-session', async (event, sessionId: string) => {
    const check = validateInput(sessionIdSchema, sessionId);
    if (!check.ok) return check;
    assertSessionAuthorized(event, sessionId);
    await databaseService.unarchiveSession(sessionId);
    return true;
  });

  ipcMain.handle('database:get-messages', async (event, sessionId: string) => {
    const check = validateInput(sessionIdSchema, sessionId);
    if (!check.ok) return check;
    assertSessionAuthorized(event, sessionId);
    return databaseService.getMessagesBySessionId(sessionId);
  });

  ipcMain.handle(
    'database:get-messages-page',
    async (event, params: { sessionId: string; limit?: number; before?: string }) => {
      const check = validateInput(
        z.object({
          sessionId: z.string(),
          limit: z.number().int().min(1).max(200).optional(),
          before: z.string().optional(),
        }),
        params
      );
      if (!check.ok) return check;
      assertSessionAuthorized(event, check.data.sessionId);
      return databaseService.getMessagesPage(
        check.data.sessionId,
        check.data.limit,
        check.data.before
      );
    }
  );

  ipcMain.handle(
    'database:create-message',
    async (
      event,
      message: {
        id: string;
        session_id: string;
        role: 'user' | 'assistant';
        content: string;
        tool_call?: string;
        plan_steps?: string;
        source?: string;
      }
    ) => {
      const check = validateInput(createMessageSchema, message);
      if (!check.ok) return check;
      assertSessionAuthorized(event, check.data.session_id);
      await databaseService.createMessage(check.data);
      return true;
    }
  );

  ipcMain.handle('database:delete-message', async (event, messageId: string) => {
    const check = validateInput(z.string(), messageId);
    if (!check.ok) return check;
    const ownerSessionId = await assertMessageAuthorized(event, messageId);
    const changed = ownerSessionId
      ? await databaseService.deleteMessageForSession(ownerSessionId, messageId)
      : (await databaseService.deleteMessage(messageId), true);
    if (!changed) throw new Error('Unauthorized session access.');
    return true;
  });

  ipcMain.handle('database:update-message', async (event, messageId: string, content: string) => {
    const idCheck = validateInput(z.string(), messageId);
    if (!idCheck.ok) return idCheck;
    const contentCheck = validateInput(z.string(), content);
    if (!contentCheck.ok) return contentCheck;
    const ownerSessionId = await assertMessageAuthorized(event, messageId);
    const changed = ownerSessionId
      ? await databaseService.updateMessageForSession(ownerSessionId, messageId, content)
      : (await databaseService.updateMessage(messageId, content), true);
    if (!changed) throw new Error('Unauthorized session access.');
    return true;
  });

  ipcMain.handle(
    'database:update-message-plan-steps',
    async (event, messageId: string, planSteps?: string) => {
      const idCheck = validateInput(z.string(), messageId);
      if (!idCheck.ok) return idCheck;
      const stepsCheck = validateInput(z.string().optional(), planSteps);
      if (!stepsCheck.ok) return stepsCheck;
      const ownerSessionId = await assertMessageAuthorized(event, messageId);
      const changed = ownerSessionId
        ? await databaseService.updateMessagePlanStepsForSession(
            ownerSessionId,
            messageId,
            planSteps
          )
        : (await databaseService.updateMessagePlanSteps(messageId, planSteps), true);
      if (!changed) throw new Error('Unauthorized session access.');
      return true;
    }
  );

  ipcMain.handle('database:get-run-events', async (event, sessionId: string, limit?: number) => {
    const check = validateInput(sessionIdSchema, sessionId);
    if (!check.ok) return check;
    assertSessionAuthorized(event, sessionId);
    return databaseService.getRunEventsBySessionId(sessionId, limit);
  });

  ipcMain.handle(
    'database:replace-run-events',
    async (
      event,
      sessionId: string,
      events: Array<{ id: string; event_json: string; timestamp: string; created_at?: string }>
    ) => {
      const idCheck = validateInput(sessionIdSchema, sessionId);
      if (!idCheck.ok) return idCheck;
      assertSessionAuthorized(event, sessionId);
      const eventsCheck = validateInput(z.array(runEventSchema), events);
      if (!eventsCheck.ok) return eventsCheck;
      await databaseService.replaceRunEvents(sessionId, events);
      return true;
    }
  );

  ipcMain.handle(
    'database:append-run-events',
    async (
      event,
      sessionId: string,
      events: Array<{ id: string; event_json: string; timestamp: string; created_at?: string }>
    ) => {
      const idCheck = validateInput(sessionIdSchema, sessionId);
      if (!idCheck.ok) return idCheck;
      assertSessionAuthorized(event, sessionId);
      const eventsCheck = validateInput(z.array(runEventSchema), events);
      if (!eventsCheck.ok) return eventsCheck;
      await databaseService.appendRunEvents(
        sessionId,
        events.map((event) => ({
          ...event,
          session_id: sessionId,
          created_at: event.created_at ?? new Date().toISOString(),
        }))
      );
      return true;
    }
  );

  ipcMain.handle('database:has-sessions', async (event) => {
    assertMainWindowAuthorized(event);
    return databaseService.hasSessions();
  });

  ipcMain.handle('database:get-projects', async (event) => {
    assertMainWindowAuthorized(event);
    return databaseService.getAllProjects();
  });

  ipcMain.handle(
    'database:create-project',
    async (
      event,
      project: { id: string; name: string; rootPath: string; description?: string }
    ) => {
      assertMainWindowAuthorized(event);
      const check = validateInput(createProjectSchema, project);
      if (!check.ok) return check;
      const existing = await databaseService.getProjectByRootPath(project.rootPath);
      if (existing) {
        await databaseService.touchProject(existing.id);
        return existing;
      }

      return databaseService.createProject(project);
    }
  );

  ipcMain.handle('database:touch-project', async (event, projectId: string) => {
    assertMainWindowAuthorized(event);
    const check = validateInput(z.string(), projectId);
    if (!check.ok) return check;
    await databaseService.touchProject(projectId);
    return true;
  });

  ipcMain.handle('database:delete-project', async (event, projectId: string) => {
    assertMainWindowAuthorized(event);
    const check = validateInput(z.string(), projectId);
    if (!check.ok) return check;
    await databaseService.deleteProject(projectId);
    return true;
  });
}

export interface SessionTreeDeletionLifecycle {
  cancelSessionTree(
    rootSessionId: string,
    sessionIds: readonly string[]
  ): Promise<{ ok: boolean; error?: string }>;
  stopTaskTerminals(
    sessionIds: readonly string[]
  ): Promise<{ ok: boolean; stopped?: number; error?: string }>;
}

const productionSessionTreeDeletionLifecycle: SessionTreeDeletionLifecycle = {
  async cancelSessionTree(rootSessionId, sessionIds) {
    try {
      const [{ agentBridgeService, subAgentCoordinator }] = await Promise.all([
        import('../modules/agent-bridge'),
      ]);
      await subAgentCoordinator.cancelTasksForParentSession(rootSessionId);
      const diagnostics = await agentBridgeService.getKernelDiagnostics();
      if (diagnostics.activeRun && sessionIds.includes(diagnostics.activeRun.sessionId)) {
        const result = await agentBridgeService.cancelActiveRun(diagnostics.activeRun.sessionId);
        if (!result.ok) return { ok: false, error: result.error || result.reason };
      }
      for (const childSessionId of sessionIds) {
        if (childSessionId === rootSessionId) continue;
        const result = await agentBridgeService.cancelSubAgentRun(childSessionId);
        if (!result.ok) {
          return { ok: false, error: 'An active sub-agent rejected cancellation.' };
        }
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  async stopTaskTerminals(sessionIds) {
    try {
      const { terminalService } = await import('../modules/terminal');
      const result = await terminalService.stopTaskSessions(sessionIds);
      return { ok: true, stopped: result.stopped };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
};
