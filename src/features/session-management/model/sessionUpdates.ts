import type { ChatMessage, ChatSession, AgentMode } from '../../../entities/session';
import type { PlanStep } from '../../../entities/run';

export function withSessionMode(session: ChatSession, mode: AgentMode): ChatSession {
  return {
    ...session,
    mode,
    updatedAt: new Date(),
  };
}

export function withSessionMeta(
  session: ChatSession,
  updates: Partial<Pick<ChatSession, 'title' | 'description' | 'mode'>>
): ChatSession {
  return {
    ...session,
    ...updates,
    updatedAt: new Date(),
  };
}

export function withMessageAdded(session: ChatSession, message: ChatMessage): ChatSession {
  return {
    ...session,
    description: session.description,
    updatedAt: new Date(),
    messages: [...session.messages, message],
  };
}

export function withMessageContentUpdated(
  session: ChatSession,
  messageId: string,
  content: string
): ChatSession {
  return {
    ...session,
    messages: session.messages.map((message) =>
      message.id === messageId ? { ...message, content } : message
    ),
    updatedAt: new Date(),
  };
}

export function withPlanStepsUpdated(
  session: ChatSession,
  messageId: string,
  planSteps?: PlanStep[]
): ChatSession {
  return {
    ...session,
    messages: session.messages.map((message) =>
      message.id === messageId ? { ...message, planSteps } : message
    ),
    updatedAt: new Date(),
  };
}

export function withMessageRemoved(session: ChatSession, messageId: string): ChatSession {
  return {
    ...session,
    messages: session.messages.filter((message) => message.id !== messageId),
    updatedAt: new Date(),
  };
}

export function withMessagesTruncatedToMessageIndex(
  session: ChatSession,
  messageIndex: number,
  replaceMessage?: ChatMessage
): ChatSession {
  if (messageIndex < 0 || messageIndex >= session.messages.length) {
    return session;
  }

  const sliced = session.messages.slice(0, messageIndex + 1);
  const messages = replaceMessage ? [...sliced.slice(0, -1), replaceMessage] : sliced;
  return {
    ...session,
    messages,
    updatedAt: new Date(),
  };
}

export function withSessionsPrepend(sessions: ChatSession[], session: ChatSession): ChatSession[] {
  return [session, ...sessions];
}

export function withSessionsRemoved(sessions: ChatSession[], sessionId: string): ChatSession[] {
  return sessions.filter((session) => session.id !== sessionId);
}

export function withSessionTitle(session: ChatSession, title: string): ChatSession {
  return {
    ...session,
    title,
    updatedAt: new Date(),
  };
}
