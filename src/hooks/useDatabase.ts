import { useCallback, useMemo } from 'react';
import type { ChatSession, ChatMessage, MessageSource, ProjectItem } from '../entities/session';
import type { AgentRunEvent, PlanStep, ToolCallData } from '../entities/run';
import { normalizeRawRunEvent, type RawRunEvent } from '../features/run-activity/model';
import { normalizeSessionMode } from '../features/session-management';
import { runDatabaseWrite } from './databaseWriteResult';

const electronAPI = window.electronAPI?.database;
type DatabaseApi = NonNullable<Window['electronAPI']['database']>;
type DatabaseSession = Awaited<ReturnType<DatabaseApi['getAllSessions']>>[number];
type DatabaseMessage = Awaited<ReturnType<DatabaseApi['getMessages']>>[number];
type DatabaseProject = Awaited<ReturnType<DatabaseApi['getProjects']>>[number];
type DatabaseRunEvent = Awaited<ReturnType<DatabaseApi['getRunEvents']>>[number];

function parseMessage(message: DatabaseMessage): ChatMessage {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    timestamp: new Date(message.timestamp),
    toolCall: message.tool_call ? (JSON.parse(message.tool_call) as ToolCallData) : undefined,
    planSteps: message.plan_steps ? (JSON.parse(message.plan_steps) as PlanStep[]) : undefined,
    source: (message as { source?: string }).source as MessageSource | undefined,
  };
}

function parseProject(project: DatabaseProject): ProjectItem {
  return {
    id: project.id,
    name: project.name,
    rootPath: project.root_path,
    description: project.description || '',
    createdAt: new Date(project.created_at),
    updatedAt: new Date(project.updated_at),
    lastOpenedAt: project.last_opened_at ? new Date(project.last_opened_at) : undefined,
  };
}

function parseSession(session: DatabaseSession): ChatSession {
  const mode = normalizeSessionMode(session.mode);
  const workspaceKind = session.workspace_kind === 'project' ? 'project' : 'projectless';
  const kind =
    session.session_kind === 'subagent' || session.id.startsWith('subagent-') ? 'subagent' : 'root';
  return {
    id: session.id,
    title: session.title,
    description: session.description || '',
    updatedAt: new Date(session.updated_at),
    mode,
    pinned: Boolean(session.pinned),
    projectId: workspaceKind === 'project' ? (session.project_id ?? undefined) : undefined,
    workspaceRoot: workspaceKind === 'project' ? (session.workspace_root ?? undefined) : undefined,
    workspaceKind,
    worktreeBindingId:
      kind === 'root' && workspaceKind === 'project'
        ? (session.worktree_binding_id ?? undefined)
        : undefined,
    kind,
    parentSessionId: session.parent_session_id ?? undefined,
    archivedAt: session.archived_at ? new Date(session.archived_at) : undefined,
    goal:
      session.goal_objective && session.goal_status && session.goal_created_at
        ? {
            threadId: session.id,
            objective: session.goal_objective,
            status: session.goal_status,
            tokenBudget: session.goal_token_budget ?? null,
            tokensUsed: session.goal_tokens_used ?? 0,
            timeUsedSeconds: session.goal_time_used_seconds ?? 0,
            createdAt: Date.parse(session.goal_created_at),
            updatedAt: Date.parse(session.goal_updated_at ?? session.goal_created_at),
          }
        : undefined,
    messages: [],
  };
}

function parseRunEvent(record: DatabaseRunEvent, sessionId: string): AgentRunEvent | null {
  try {
    const value = JSON.parse(record.event_json) as Record<string, unknown>;
    return normalizeRawRunEvent({
      ...value,
      sessionId: typeof value.sessionId === 'string' ? value.sessionId : sessionId,
      timestamp: typeof value.timestamp === 'string' ? value.timestamp : record.timestamp,
    } as RawRunEvent);
  } catch {
    return null;
  }
}

export function useDatabase() {
  const getAllSessions = useCallback(async (): Promise<ChatSession[]> => {
    if (!electronAPI) return [];
    const sessions = await electronAPI.getAllSessions();
    return sessions.map(parseSession);
  }, []);

  const getArchivedSessions = useCallback(async (): Promise<ChatSession[]> => {
    if (!electronAPI?.getArchivedSessions) return [];
    const sessions = await electronAPI.getArchivedSessions();
    return sessions.map(parseSession);
  }, []);

  const getSessionById = useCallback(
    async (sessionId: string): Promise<ChatSession | undefined> => {
      if (!electronAPI) return undefined;
      try {
        const session = await electronAPI.getSessionById(sessionId);
        if (!session) return undefined;
        return parseSession(session);
      } catch {
        return undefined;
      }
    },
    []
  );

  const getMessages = useCallback(async (sessionId: string): Promise<ChatMessage[]> => {
    if (!electronAPI) return [];
    const messages = await electronAPI.getMessages(sessionId);
    return messages.map(parseMessage);
  }, []);

  const getMessagesPage = useCallback(
    async (
      sessionId: string,
      opts?: { limit?: number; before?: string }
    ): Promise<{ messages: ChatMessage[]; hasMore: boolean }> => {
      if (!electronAPI?.getMessagesPage) {
        // Fallback: use full load, return as single page
        const all = await getMessages(sessionId);
        return { messages: all, hasMore: false };
      }
      const result = await electronAPI.getMessagesPage({
        sessionId,
        limit: opts?.limit,
        before: opts?.before,
      });
      return {
        messages: (result.messages as DatabaseMessage[]).map(parseMessage),
        hasMore: result.hasMore,
      };
    },
    [getMessages]
  );

  const getRunEvents = useCallback(async (sessionId: string): Promise<AgentRunEvent[]> => {
    if (!electronAPI?.getRunEvents) return [];
    try {
      const records = await electronAPI.getRunEvents(sessionId);
      return records
        .map((record) => parseRunEvent(record, sessionId))
        .filter((event): event is AgentRunEvent => Boolean(event));
    } catch {
      return [];
    }
  }, []);

  const createSession = useCallback(
    async (session: Omit<ChatSession, 'updatedAt' | 'messages'>): Promise<boolean> => {
      if (!electronAPI) return false;
      return runDatabaseWrite(() =>
        electronAPI.createSession({
          id: session.id,
          title: session.title,
          description: session.description,
          mode: session.mode,
          projectId: session.projectId,
          workspaceRoot: session.workspaceRoot,
          workspaceKind: session.workspaceKind,
          worktreeBindingId:
            session.kind !== 'subagent' && !session.id.startsWith('subagent-')
              ? session.worktreeBindingId
              : undefined,
          kind: session.kind,
          parentSessionId: session.parentSessionId,
        })
      );
    },
    []
  );

  const updateSession = useCallback(
    async (
      sessionId: string,
      updates: {
        title?: string;
        description?: string;
        mode?: string;
        projectId?: string | null;
        workspaceRoot?: string | null;
        workspaceKind?: 'project' | 'projectless';
        archivedAt?: string | null;
      }
    ): Promise<boolean> => {
      if (!electronAPI) return false;
      return runDatabaseWrite(() => electronAPI.updateSession(sessionId, updates));
    },
    []
  );

  const deleteSession = useCallback(async (sessionId: string): Promise<boolean> => {
    if (!electronAPI) return false;
    return runDatabaseWrite(() => electronAPI.deleteSession(sessionId));
  }, []);

  const archiveSession = useCallback(async (sessionId: string): Promise<boolean> => {
    if (!electronAPI?.archiveSession) return false;
    return runDatabaseWrite(() => electronAPI.archiveSession(sessionId));
  }, []);

  const unarchiveSession = useCallback(async (sessionId: string): Promise<boolean> => {
    if (!electronAPI?.unarchiveSession) return false;
    return runDatabaseWrite(() => electronAPI.unarchiveSession(sessionId));
  }, []);

  const createMessage = useCallback(
    async (message: ChatMessage, sessionId: string): Promise<boolean> => {
      if (!electronAPI) return false;
      return runDatabaseWrite(() =>
        electronAPI.createMessage({
          id: message.id,
          session_id: sessionId,
          role: message.role,
          content: message.content,
          tool_call: message.toolCall ? JSON.stringify(message.toolCall) : undefined,
          plan_steps: message.planSteps ? JSON.stringify(message.planSteps) : undefined,
          source: message.source,
        })
      );
    },
    []
  );

  const deleteMessage = useCallback(async (messageId: string): Promise<boolean> => {
    if (!electronAPI) return false;
    return runDatabaseWrite(() => electronAPI.deleteMessage(messageId));
  }, []);

  const updateMessage = useCallback(
    async (messageId: string, content: string): Promise<boolean> => {
      if (!electronAPI) return false;
      return runDatabaseWrite(() => electronAPI.updateMessage(messageId, content));
    },
    []
  );

  const updateMessagePlanSteps = useCallback(
    async (messageId: string, planSteps?: PlanStep[]): Promise<boolean> => {
      if (!electronAPI?.updateMessagePlanSteps) return false;
      return runDatabaseWrite(() =>
        electronAPI.updateMessagePlanSteps(
          messageId,
          planSteps ? JSON.stringify(planSteps) : undefined
        )
      );
    },
    []
  );

  const hasSessions = useCallback(async (): Promise<boolean> => {
    if (!electronAPI) return false;
    return electronAPI.hasSessions();
  }, []);

  const getProjects = useCallback(async (): Promise<ProjectItem[]> => {
    if (!electronAPI?.getProjects) return [];
    try {
      const projects = await electronAPI.getProjects();
      return projects.map(parseProject);
    } catch {
      return [];
    }
  }, []);

  const createProject = useCallback(
    async (project: {
      id: string;
      name: string;
      rootPath: string;
      description?: string;
    }): Promise<ProjectItem | undefined> => {
      if (!electronAPI?.createProject) return undefined;
      try {
        const created = await electronAPI.createProject(project);
        return parseProject(created);
      } catch {
        return undefined;
      }
    },
    []
  );

  const touchProject = useCallback(async (projectId: string): Promise<boolean> => {
    if (!electronAPI?.touchProject) return false;
    try {
      await electronAPI.touchProject(projectId);
      return true;
    } catch {
      return false;
    }
  }, []);

  const deleteProject = useCallback(async (projectId: string): Promise<boolean> => {
    if (!electronAPI?.deleteProject) return false;
    try {
      await electronAPI.deleteProject(projectId);
      return true;
    } catch {
      return false;
    }
  }, []);

  return useMemo(
    () => ({
      getAllSessions,
      getArchivedSessions,
      getSessionById,
      getMessages,
      getMessagesPage,
      getRunEvents,
      createSession,
      updateSession,
      deleteSession,
      archiveSession,
      unarchiveSession,
      createMessage,
      deleteMessage,
      updateMessage,
      updateMessagePlanSteps,
      hasSessions,
      getProjects,
      createProject,
      touchProject,
      deleteProject,
    }),
    [
      getAllSessions,
      getArchivedSessions,
      getSessionById,
      getMessages,
      getMessagesPage,
      getRunEvents,
      createSession,
      updateSession,
      deleteSession,
      archiveSession,
      unarchiveSession,
      createMessage,
      deleteMessage,
      updateMessage,
      updateMessagePlanSteps,
      hasSessions,
      getProjects,
      createProject,
      touchProject,
      deleteProject,
    ]
  );
}
