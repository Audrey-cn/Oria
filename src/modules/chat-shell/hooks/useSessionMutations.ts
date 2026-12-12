import {
  useCallback,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { ChatSession } from '../../../entities/session';
import type { useDatabase } from '../../../hooks/useDatabase';
import {
  addSessionAtTop,
  createAutoSession,
  removeSessionAndResolveCurrent,
  renameSessionById,
} from '../../../features/session-management';
import { generateId } from '../../../shared/utils';
import {
  deletePersistedSession,
  persistSessionWithMessages,
  renamePersistedSession,
} from './sessionPersistence';

type DatabaseController = ReturnType<typeof useDatabase>;
type SessionListSetter = (
  updater: ChatSession[] | ((items: ChatSession[]) => ChatSession[])
) => void;
type SessionIdSetter = (updater: string | ((current: string) => string)) => void;

export interface SessionWorkspaceAssignment {
  projectId?: string;
  workspaceRoot?: string;
  workspaceKind?: 'project' | 'projectless';
  worktreeBindingId?: string;
}

export function workspaceSessionFields(
  workspace?: SessionWorkspaceAssignment
): Pick<ChatSession, 'projectId' | 'workspaceRoot' | 'workspaceKind' | 'worktreeBindingId'> {
  const workspaceKind =
    workspace?.workspaceKind ?? (workspace?.projectId ? 'project' : 'projectless');
  const isProject = workspaceKind === 'project';
  return {
    projectId: isProject ? workspace?.projectId : undefined,
    workspaceRoot: isProject ? workspace?.workspaceRoot : undefined,
    workspaceKind,
    worktreeBindingId: isProject ? workspace?.worktreeBindingId : undefined,
  };
}

export function canDuplicateSession(session: Pick<ChatSession, 'worktreeBindingId'>): boolean {
  return !session.worktreeBindingId;
}

export function fallbackWorkspaceAfterArchive(
  session: Pick<ChatSession, 'projectId' | 'workspaceRoot' | 'workspaceKind' | 'worktreeBindingId'>
): SessionWorkspaceAssignment | undefined {
  if (session.worktreeBindingId || session.workspaceKind !== 'project') return undefined;
  return {
    projectId: session.projectId,
    workspaceRoot: session.workspaceRoot,
    workspaceKind: 'project',
  };
}

interface UseSessionMutationsParams {
  db: DatabaseController;
  sessionsRef: MutableRefObject<ChatSession[]>;
  currentSessionIdRef: MutableRefObject<string>;
  bumpSessionMembershipVersion: () => void;
  archivedSessions: ChatSession[];
  setArchivedSessions: Dispatch<SetStateAction<ChatSession[]>>;
  setCurrentSessionId: SessionIdSetter;
  setSessions: SessionListSetter;
}

export interface SessionCreationFlight {
  current: Promise<string> | null;
}

export function createSessionSingleFlight(
  flight: SessionCreationFlight,
  create: () => Promise<string>
): Promise<string> {
  if (flight.current) return flight.current;
  const task = create();
  flight.current = task;
  const clear = () => {
    if (flight.current === task) flight.current = null;
  };
  void task.then(clear, clear);
  return task;
}

export function useSessionMutations({
  db,
  sessionsRef,
  currentSessionIdRef,
  bumpSessionMembershipVersion,
  archivedSessions,
  setArchivedSessions,
  setCurrentSessionId,
  setSessions,
}: UseSessionMutationsParams) {
  const sessionCreationFlightRef = useRef<SessionCreationFlight>({ current: null });
  const createSession = useCallback(
    (workspace?: SessionWorkspaceAssignment) =>
      createSessionSingleFlight(sessionCreationFlightRef.current, async () => {
        const session: ChatSession = {
          ...createAutoSession(),
          ...workspaceSessionFields(workspace),
        };

        if (!session.messages[0] || !(await persistSessionWithMessages(db, session))) return '';

        bumpSessionMembershipVersion();
        setSessions((items) => addSessionAtTop(items, session));
        setCurrentSessionId(session.id);
        return session.id;
      }),
    [bumpSessionMembershipVersion, db, setCurrentSessionId, setSessions]
  );

  const removeSessionLocally = useCallback(
    (id: string) => {
      bumpSessionMembershipVersion();
      setSessions((items) => {
        const latestResult = removeSessionAndResolveCurrent(items, id, currentSessionIdRef.current);
        setCurrentSessionId(latestResult.nextCurrentId);
        return latestResult.sessions;
      });
      setArchivedSessions((items) => items.filter((session) => session.id !== id));
    },
    [
      bumpSessionMembershipVersion,
      currentSessionIdRef,
      setArchivedSessions,
      setCurrentSessionId,
      setSessions,
    ]
  );

  const deleteSession = useCallback(
    async (id: string) => {
      const result = await deletePersistedSession({
        db,
        id,
        sessions: sessionsRef.current,
        currentSessionId: currentSessionIdRef.current,
      });
      if (!result) return false;

      removeSessionLocally(id);
      return true;
    },
    [currentSessionIdRef, db, removeSessionLocally, sessionsRef]
  );

  const archiveSession = useCallback(
    async (id: string) => {
      const session = sessionsRef.current.find((item) => item.id === id);
      if (!session) return;

      const archivedAt = new Date();
      const archived = await db.archiveSession(id);
      if (!archived) return;
      bumpSessionMembershipVersion();
      setArchivedSessions((items) => [
        { ...session, archivedAt },
        ...items.filter((item) => item.id !== id),
      ]);

      const result = removeSessionAndResolveCurrent(
        sessionsRef.current,
        id,
        currentSessionIdRef.current
      );
      setSessions(result.sessions);
      setCurrentSessionId(result.nextCurrentId);

      if (!result.nextCurrentId) {
        await createSession(fallbackWorkspaceAfterArchive(session));
      }
    },
    [
      createSession,
      bumpSessionMembershipVersion,
      currentSessionIdRef,
      db,
      sessionsRef,
      setArchivedSessions,
      setCurrentSessionId,
      setSessions,
    ]
  );

  const unarchiveSession = useCallback(
    async (id: string) => {
      const session = archivedSessions.find((item) => item.id === id);
      if (!session) return;

      const restoredFromStore = await db.unarchiveSession(id);
      if (!restoredFromStore) return;
      bumpSessionMembershipVersion();
      const restored: ChatSession = {
        ...session,
        archivedAt: undefined,
        updatedAt: new Date(),
      };

      setArchivedSessions((items) => items.filter((item) => item.id !== id));
      setSessions((items) =>
        addSessionAtTop(
          items.filter((item) => item.id !== id),
          restored
        )
      );
      setCurrentSessionId(id);
    },
    [
      archivedSessions,
      bumpSessionMembershipVersion,
      db,
      setArchivedSessions,
      setCurrentSessionId,
      setSessions,
    ]
  );

  const renameSession = useCallback(
    async (id: string, title: string) => {
      const nextTitle = title.trim();
      if (!id || !nextTitle) return;

      const renamedSessions = await renamePersistedSession({
        db,
        id,
        title: nextTitle,
        sessions: sessionsRef.current,
      });
      if (!renamedSessions) return;
      setSessions((items) => renameSessionById(items, id, nextTitle));
    },
    [db, sessionsRef, setSessions]
  );

  const toggleSessionPinned = useCallback(
    async (id: string) => {
      const session = sessionsRef.current.find((item) => item.id === id);
      const api = window.electronAPI?.threadState;
      if (!session || !api) return false;
      const pinned = !session.pinned;
      try {
        await api.setPinned(id, pinned);
      } catch {
        return false;
      }
      setSessions((items) => {
        return items.map((item) => (item.id === id ? { ...item, pinned } : item));
      });
      return true;
    },
    [sessionsRef, setSessions]
  );

  const duplicateSession = useCallback(
    async (id: string, options?: { titleSuffix?: string }) => {
      const source = sessionsRef.current.find((session) => session.id === id);
      if (!source) return;
      if (!canDuplicateSession(source)) return;

      const keepWorkspace = source.workspaceKind === 'project';
      const titleSuffix = options?.titleSuffix?.trim() || 'copy';
      const forkedMessages = source.messages.map((message) => ({
        ...message,
        id: generateId(),
        timestamp: new Date(message.timestamp),
      }));
      const forked: ChatSession = {
        ...source,
        id: generateId(),
        title: `${source.title} ${titleSuffix}`,
        description: source.description || 'Conversation duplicate',
        updatedAt: new Date(),
        pinned: false,
        projectId: keepWorkspace ? source.projectId : undefined,
        workspaceRoot: keepWorkspace ? source.workspaceRoot : undefined,
        workspaceKind: keepWorkspace ? 'project' : 'projectless',
        worktreeBindingId: undefined,
        archivedAt: undefined,
        messages: forkedMessages,
      };

      if (!(await persistSessionWithMessages(db, forked))) return;
      bumpSessionMembershipVersion();
      setSessions((items) => addSessionAtTop(items, forked));
      setCurrentSessionId(forked.id);
    },
    [bumpSessionMembershipVersion, db, sessionsRef, setCurrentSessionId, setSessions]
  );

  // 消息级分支（Codex "branch to new chat" 同构）：以目标消息为界（含该消息）
  // 克隆历史生成新会话。Codex 通过 branching_from_conversation_title 元数据
  // 保留来源；此处沿用 duplicate 的 titleSuffix 机制区分来源。
  const branchSession = useCallback(
    async (id: string, messageId: string, options?: { titleSuffix?: string }): Promise<boolean> => {
      const source = sessionsRef.current.find((session) => session.id === id);
      if (!source) return false;
      if (!canDuplicateSession(source)) return false;

      const cutIndex = source.messages.findIndex((message) => message.id === messageId);
      if (cutIndex < 0) return false;

      const keepWorkspace = source.workspaceKind === 'project';
      const titleSuffix = options?.titleSuffix?.trim();
      const forkedMessages = source.messages.slice(0, cutIndex + 1).map((message) => ({
        ...message,
        id: generateId(),
        timestamp: new Date(message.timestamp),
      }));
      const forked: ChatSession = {
        ...source,
        id: generateId(),
        title: titleSuffix ? `${source.title} ${titleSuffix}` : source.title,
        description: source.description || 'Branched from conversation',
        updatedAt: new Date(),
        pinned: false,
        projectId: keepWorkspace ? source.projectId : undefined,
        workspaceRoot: keepWorkspace ? source.workspaceRoot : undefined,
        workspaceKind: keepWorkspace ? 'project' : 'projectless',
        worktreeBindingId: undefined,
        archivedAt: undefined,
        messages: forkedMessages,
      };

      if (!(await persistSessionWithMessages(db, forked))) return false;
      bumpSessionMembershipVersion();
      setSessions((items) => addSessionAtTop(items, forked));
      setCurrentSessionId(forked.id);
      return true;
    },
    [bumpSessionMembershipVersion, db, sessionsRef, setCurrentSessionId, setSessions]
  );

  return {
    archiveSession,
    branchSession,
    createSession,
    deleteSession,
    duplicateSession,
    removeSessionLocally,
    renameSession,
    toggleSessionPinned,
    unarchiveSession,
  };
}
