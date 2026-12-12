import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export interface SessionCreateRequest {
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

export interface SessionUpdateRequest {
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

export interface MessageCreateRequest {
  id: string;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_call?: string;
  plan_steps?: string;
  source?: string;
}

export interface ProjectCreateRequest {
  id: string;
  name: string;
  rootPath: string;
  description?: string;
}

export interface RunEventRecordRequest {
  id: string;
  event_json: string;
  timestamp: string;
  created_at?: string;
}

export interface MessagesPageParams {
  sessionId: string;
  limit?: number;
  before?: string;
}

export interface MessagesPageResult {
  messages: Record<string, unknown>[];
  hasMore: boolean;
}

export function createDatabaseApi(ipcRenderer: IpcRenderer) {
  return {
    getAllSessions: () => ipcRenderer.invoke(ch('database:get-all-sessions')),
    getArchivedSessions: () => ipcRenderer.invoke(ch('database:get-archived-sessions')),
    getSessionById: (sessionId: string) =>
      ipcRenderer.invoke(ch('database:get-session-by-id'), sessionId),
    createSession: (session: SessionCreateRequest) =>
      ipcRenderer.invoke(ch('database:create-session'), session),
    updateSession: (sessionId: string, updates: SessionUpdateRequest) =>
      ipcRenderer.invoke(ch('database:update-session'), sessionId, updates),
    deleteSession: (sessionId: string) =>
      ipcRenderer.invoke(ch('database:delete-session'), sessionId),
    archiveSession: (sessionId: string) =>
      ipcRenderer.invoke(ch('database:archive-session'), sessionId),
    unarchiveSession: (sessionId: string) =>
      ipcRenderer.invoke(ch('database:unarchive-session'), sessionId),
    getMessages: (sessionId: string) => ipcRenderer.invoke(ch('database:get-messages'), sessionId),
    getMessagesPage: (params: MessagesPageParams) =>
      ipcRenderer.invoke(ch('database:get-messages-page'), params),
    createMessage: (message: MessageCreateRequest) =>
      ipcRenderer.invoke(ch('database:create-message'), message),
    deleteMessage: (messageId: string) =>
      ipcRenderer.invoke(ch('database:delete-message'), messageId),
    updateMessage: (messageId: string, content: string) =>
      ipcRenderer.invoke(ch('database:update-message'), messageId, content),
    updateMessagePlanSteps: (messageId: string, planSteps?: string) =>
      ipcRenderer.invoke(ch('database:update-message-plan-steps'), messageId, planSteps),
    getRunEvents: (sessionId: string, limit?: number) =>
      ipcRenderer.invoke(ch('database:get-run-events'), sessionId, limit),
    replaceRunEvents: (sessionId: string, events: RunEventRecordRequest[]) =>
      ipcRenderer.invoke(ch('database:replace-run-events'), sessionId, events),
    appendRunEvents: (sessionId: string, events: RunEventRecordRequest[]) =>
      ipcRenderer.invoke(ch('database:append-run-events'), sessionId, events),
    hasSessions: () => ipcRenderer.invoke(ch('database:has-sessions')),
    getProjects: () => ipcRenderer.invoke(ch('database:get-projects')),
    createProject: (project: ProjectCreateRequest) =>
      ipcRenderer.invoke(ch('database:create-project'), project),
    touchProject: (projectId: string) =>
      ipcRenderer.invoke(ch('database:touch-project'), projectId),
    deleteProject: (projectId: string) =>
      ipcRenderer.invoke(ch('database:delete-project'), projectId),
  };
}
