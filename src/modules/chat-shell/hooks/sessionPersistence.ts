import type { ChatSession } from '../../../entities/session';
import {
  removeSessionAndResolveCurrent,
  renameSessionById,
  type SessionDeleteState,
} from '../../../features/session-management';

export { runDatabaseWrite } from '../../../hooks/databaseWriteResult';

export const PINNED_SESSION_IDS_STORAGE_KEY = 'new-cc:pinned-session-ids';
export const VISIBLE_TURN_QUEUE_STORAGE_KEY = 'new-cc-visible-turn-queue-v1';

export function isRootConversationSession(session: Pick<ChatSession, 'id' | 'kind'>): boolean {
  return session.kind !== 'subagent' && !session.id.startsWith('subagent-');
}

export function resolveAccessibleNotificationSessionId(
  navigation: unknown,
  sessions: readonly Pick<ChatSession, 'id'>[]
): string | null {
  if (!navigation || typeof navigation !== 'object') return null;
  const candidate = navigation as { kind?: unknown; sessionId?: unknown };
  if (candidate.kind !== 'open-session' || typeof candidate.sessionId !== 'string') return null;
  const sessionId = candidate.sessionId.trim();
  return sessionId && sessions.some((session) => session.id === sessionId) ? sessionId : null;
}

export interface SessionPersistenceDatabase {
  hasSessions: () => Promise<boolean>;
  getAllSessions: () => Promise<ChatSession[]>;
  getArchivedSessions: () => Promise<ChatSession[]>;
  getSessionById?: (sessionId: string) => Promise<ChatSession | undefined>;
  createSession: (session: Omit<ChatSession, 'updatedAt' | 'messages'>) => Promise<boolean>;
  createMessage: (message: ChatSession['messages'][number], sessionId: string) => Promise<boolean>;
  deleteSession: (sessionId: string) => Promise<boolean>;
  updateSession: (sessionId: string, updates: { title?: string }) => Promise<boolean>;
}

export interface HydratedSessionState {
  sessions: ChatSession[];
  archivedSessions: ChatSession[];
  currentSessionId: string;
  error: Error | null;
}

function preferredSessionId(preferredId: string, sessions: ChatSession[]) {
  return preferredId && sessions.some((session) => session.id === preferredId)
    ? preferredId
    : (sessions[0]?.id ?? '');
}

export function mergeHydratedSessions(
  hydratedSessions: ChatSession[],
  currentSessions: ChatSession[]
): ChatSession[] {
  const currentById = new Map(currentSessions.map((session) => [session.id, session]));
  const hydratedIds = new Set(hydratedSessions.map((session) => session.id));

  return [
    ...hydratedSessions.map((session) => currentById.get(session.id) ?? session),
    ...currentSessions.filter((session) => !hydratedIds.has(session.id)),
  ];
}

/**
 * A failed read must never discard sessions that became available in memory
 * while the read was pending. The error state will keep the composer hidden
 * until the next successful hydration.
 */
export function resolveSessionsAfterHydration(
  hydratedState: HydratedSessionState,
  currentSessions: ChatSession[]
): ChatSession[] {
  return hydratedState.error
    ? currentSessions
    : mergeHydratedSessions(hydratedState.sessions, currentSessions);
}

export async function persistSessionWithMessages(
  db: Pick<SessionPersistenceDatabase, 'createSession' | 'createMessage' | 'deleteSession'>,
  session: ChatSession
): Promise<boolean> {
  const created = await db.createSession({
    id: session.id,
    title: session.title,
    description: session.description,
    mode: session.mode,
    projectId: session.projectId,
    workspaceRoot: session.workspaceRoot,
    workspaceKind: session.workspaceKind,
    worktreeBindingId: isRootConversationSession(session) ? session.worktreeBindingId : undefined,
    kind: session.kind,
    parentSessionId: session.parentSessionId,
  });
  if (!created) return false;

  for (const message of session.messages) {
    if (await db.createMessage(message, session.id)) continue;
    await db.deleteSession(session.id);
    return false;
  }

  return true;
}

export async function deletePersistedSession({
  db,
  id,
  sessions,
  currentSessionId,
}: {
  db: Pick<SessionPersistenceDatabase, 'deleteSession'>;
  id: string;
  sessions: ChatSession[];
  currentSessionId: string;
}): Promise<SessionDeleteState | null> {
  if (!(await db.deleteSession(id))) return null;
  return removeSessionAndResolveCurrent(sessions, id, currentSessionId);
}

export async function renamePersistedSession({
  db,
  id,
  title,
  sessions,
}: {
  db: Pick<SessionPersistenceDatabase, 'updateSession'>;
  id: string;
  title: string;
  sessions: ChatSession[];
}): Promise<ChatSession[] | null> {
  const nextTitle = title.trim();
  if (!id || !nextTitle || !(await db.updateSession(id, { title: nextTitle }))) return null;
  return renameSessionById(sessions, id, nextTitle);
}

export async function hydratePersistedSessions({
  db,
  hydrateMessages,
  initialSessions,
  requestedSessionId,
  createAutoSession,
}: {
  db: SessionPersistenceDatabase;
  hydrateMessages: (session: ChatSession) => Promise<ChatSession>;
  initialSessions: ChatSession[];
  requestedSessionId: string;
  createAutoSession?: () => ChatSession;
}): Promise<HydratedSessionState> {
  try {
    if (requestedSessionId && db.getSessionById) {
      const requestedSession = await db.getSessionById(requestedSessionId);
      if (!requestedSession) {
        return {
          sessions: [],
          archivedSessions: [],
          currentSessionId: '',
          error: new Error('Requested session was not found or is not authorized.'),
        };
      }
      const hydratedSession = await hydrateMessages(requestedSession);
      return {
        sessions: [hydratedSession],
        archivedSessions: [],
        currentSessionId: hydratedSession.id,
        error: null,
      };
    }

    if (await db.hasSessions()) {
      const dbSessions = await db.getAllSessions();
      const dbArchivedSessions = await db.getArchivedSessions();
      const sessions = await Promise.all(
        dbSessions.filter(isRootConversationSession).map(hydrateMessages)
      );
      const archivedSessions = await Promise.all(
        dbArchivedSessions.filter(isRootConversationSession).map(hydrateMessages)
      );

      let visibleSessions = sessions;
      let error: Error | null = null;
      if (visibleSessions.length === 0 && createAutoSession) {
        const session = createAutoSession();
        if (await persistSessionWithMessages(db, session)) {
          visibleSessions = [session];
        } else {
          error = new Error('Unable to persist an automatic session.');
        }
      }

      return {
        sessions: visibleSessions,
        archivedSessions,
        currentSessionId: preferredSessionId(requestedSessionId, visibleSessions),
        error,
      };
    }

    const sessions: ChatSession[] = [];
    for (const session of initialSessions) {
      if (await persistSessionWithMessages(db, session)) sessions.push(session);
    }

    return {
      sessions,
      archivedSessions: [],
      currentSessionId: preferredSessionId(requestedSessionId, sessions),
      error:
        sessions.length === 0 && initialSessions.length > 0
          ? new Error('Unable to persist initial sessions.')
          : null,
    };
  } catch (error) {
    return {
      sessions: [],
      archivedSessions: [],
      currentSessionId: '',
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }
}

export function readRequestedSessionId() {
  if (typeof window === 'undefined') return '';

  try {
    return new URLSearchParams(window.location.search).get('sessionId')?.trim() ?? '';
  } catch {
    return '';
  }
}

type LegacyStorage = Pick<Storage, 'getItem' | 'removeItem'>;

type LegacyThreadStateApi = {
  importLegacy(input: {
    pinnedSessionIds: string[];
    queues: Array<{
      threadId: string;
      turns: Array<{
        id: string;
        content: string;
        attachmentPaths?: string[];
        kernelId?: string;
      }>;
    }>;
  }): Promise<{ ok: true }>;
};

/** One-way bridge from the two renderer-owned legacy keys into backend state. */
export async function importLegacyThreadState(
  storage: LegacyStorage,
  api: LegacyThreadStateApi
): Promise<boolean> {
  const pinnedRaw = storage.getItem(PINNED_SESSION_IDS_STORAGE_KEY);
  const queueRaw = storage.getItem(VISIBLE_TURN_QUEUE_STORAGE_KEY);
  if (!pinnedRaw && !queueRaw) return true;
  try {
    const pinnedValue = pinnedRaw ? (JSON.parse(pinnedRaw) as unknown) : [];
    const queueValue = queueRaw ? (JSON.parse(queueRaw) as unknown) : {};
    const pinnedSessionIds = Array.isArray(pinnedValue)
      ? pinnedValue.filter((item): item is string => typeof item === 'string' && Boolean(item))
      : [];
    const queues =
      queueValue && typeof queueValue === 'object' && !Array.isArray(queueValue)
        ? Object.entries(queueValue as Record<string, unknown>)
            .filter(([threadId, turns]) => Boolean(threadId) && Array.isArray(turns))
            .map(([threadId, turns]) => ({
              threadId,
              turns: (turns as unknown[])
                .filter(
                  (turn): turn is Record<string, unknown> =>
                    Boolean(turn) && typeof turn === 'object' && !Array.isArray(turn)
                )
                .filter(
                  (turn) =>
                    typeof turn.id === 'string' &&
                    typeof turn.content === 'string' &&
                    Boolean(turn.content.trim())
                )
                .map((turn) => ({
                  id: turn.id as string,
                  content: (turn.content as string).trim(),
                  attachmentPaths: Array.isArray(turn.attachmentPaths)
                    ? turn.attachmentPaths.filter(
                        (item): item is string => typeof item === 'string'
                      )
                    : [],
                  ...(typeof turn.kernelId === 'string' ? { kernelId: turn.kernelId } : {}),
                })),
            }))
            .filter((entry) => entry.turns.length > 0)
        : [];
    const result = await api.importLegacy({ pinnedSessionIds, queues });
    if (!result?.ok) return false;
    if (pinnedRaw) storage.removeItem(PINNED_SESSION_IDS_STORAGE_KEY);
    if (queueRaw) storage.removeItem(VISIBLE_TURN_QUEUE_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
