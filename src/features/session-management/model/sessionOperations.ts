import type { ChatSession } from '../../../entities/session';
import { generateId } from '../../../shared/utils';
import { createWelcomeMessage, NEW_CHAT_TITLE } from './sessionMessages';
import { withSessionTitle, withSessionsPrepend, withSessionsRemoved } from './sessionUpdates';

export function createAutoSession(): ChatSession {
  return {
    id: generateId(),
    title: NEW_CHAT_TITLE,
    description: 'Ready',
    updatedAt: new Date(),
    mode: 'auto',
    messages: [createWelcomeMessage()],
  };
}

export function addSessionAtTop(sessions: ChatSession[], session: ChatSession): ChatSession[] {
  return withSessionsPrepend(sessions, session);
}

export interface SessionDeleteState {
  sessions: ChatSession[];
  nextCurrentId: string;
}

export function removeSessionAndResolveCurrent(
  sessions: ChatSession[],
  removedSessionId: string,
  currentSessionId: string
): SessionDeleteState {
  const sessionsAfterRemoval = withSessionsRemoved(sessions, removedSessionId);
  const nextCurrentId =
    currentSessionId === removedSessionId ? sessionsAfterRemoval[0]?.id || '' : currentSessionId;

  return {
    sessions: sessionsAfterRemoval,
    nextCurrentId,
  };
}

export function renameSessionById(
  sessions: ChatSession[],
  sessionId: string,
  title: string
): ChatSession[] {
  const nextTitle = title.trim();
  if (!sessionId || !nextTitle) {
    return sessions;
  }

  return sessions.map((session) =>
    session.id === sessionId ? withSessionTitle(session, nextTitle) : session
  );
}
