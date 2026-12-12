import type { ChatMessage, ChatSession } from '../../../entities/session';
import type { PlanStep } from '../../../entities/run';

type MessageCreator = Pick<
  {
    createMessage: (message: ChatMessage, sessionId: string) => Promise<boolean>;
  },
  'createMessage'
>;

type MessageEditor = Pick<
  {
    updateMessage: (messageId: string, content: string) => Promise<boolean>;
  },
  'updateMessage'
>;

type MessagePlanEditor = Pick<
  {
    updateMessagePlanSteps: (messageId: string, planSteps?: PlanStep[]) => Promise<boolean>;
  },
  'updateMessagePlanSteps'
>;

type MessageDeleter = Pick<
  {
    deleteMessage: (messageId: string) => Promise<boolean>;
  },
  'deleteMessage'
>;

type SessionMetadataWriter = Pick<
  {
    updateSession: (
      sessionId: string,
      updates: { title?: string; description?: string; mode?: string }
    ) => Promise<boolean>;
  },
  'updateSession'
>;

type RegenerationDatabase = MessageCreator & MessageEditor & MessageDeleter & SessionMetadataWriter;
type MessageMetadataDatabase = MessageCreator & MessageDeleter & SessionMetadataWriter;
type PlanMetadataDatabase = MessagePlanEditor & SessionMetadataWriter;

async function databaseWrite(operation: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await operation()) === true;
  } catch {
    return false;
  }
}

function messagesMatch(left: ChatMessage, right: ChatMessage): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Applies an asynchronous session transition as a delta over the newest session snapshot.
 * Concurrent title/mode edits and messages unrelated to the transition remain intact.
 */
export function rebaseSessionUpdate(
  baseSession: ChatSession,
  currentSession: ChatSession,
  nextSession: ChatSession
): ChatSession {
  const baseMessages = new Map(baseSession.messages.map((message) => [message.id, message]));
  const nextMessages = new Map(nextSession.messages.map((message) => [message.id, message]));
  const removedIds = new Set(
    baseSession.messages
      .filter((message) => !nextMessages.has(message.id))
      .map((message) => message.id)
  );
  const changedMessages = nextSession.messages.filter((message) => {
    const baseMessage = baseMessages.get(message.id);
    return !baseMessage || !messagesMatch(baseMessage, message);
  });
  const changedById = new Map(changedMessages.map((message) => [message.id, message]));
  const rebasedMessages = currentSession.messages
    .filter((message) => !removedIds.has(message.id))
    .map((message) => changedById.get(message.id) ?? message);
  const existingIds = new Set(rebasedMessages.map((message) => message.id));

  for (const message of changedMessages) {
    if (!existingIds.has(message.id)) rebasedMessages.push(message);
  }

  return {
    ...currentSession,
    title: currentSession.title === baseSession.title ? nextSession.title : currentSession.title,
    description:
      currentSession.description === baseSession.description
        ? nextSession.description
        : currentSession.description,
    mode: currentSession.mode === baseSession.mode ? nextSession.mode : currentSession.mode,
    messages: rebasedMessages,
  };
}

export function resolvePersistedPlanFailureSession(
  committedSession: ChatSession,
  failedSession: ChatSession,
  failedStepsPersisted: boolean
): ChatSession {
  return failedStepsPersisted ? failedSession : committedSession;
}

export function persistUserMessage(
  db: MessageCreator,
  message: ChatMessage,
  sessionId: string
): Promise<boolean> {
  return databaseWrite(() => db.createMessage(message, sessionId));
}

export function persistAssistantMessage(
  db: MessageCreator,
  message: ChatMessage,
  sessionId: string
): Promise<boolean> {
  return databaseWrite(() => db.createMessage(message, sessionId));
}

export function persistMessageContent(
  db: MessageEditor,
  messageId: string,
  content: string
): Promise<boolean> {
  return databaseWrite(() => db.updateMessage(messageId, content));
}

export function persistMessageDeletion(db: MessageDeleter, messageId: string): Promise<boolean> {
  return databaseWrite(() => db.deleteMessage(messageId));
}

export function persistPlanSteps(
  db: MessagePlanEditor,
  messageId: string,
  planSteps?: PlanStep[]
): Promise<boolean> {
  return databaseWrite(() => db.updateMessagePlanSteps(messageId, planSteps));
}

export function persistSessionMetadata(
  db: SessionMetadataWriter,
  session: ChatSession
): Promise<boolean> {
  return databaseWrite(() =>
    db.updateSession(session.id, {
      title: session.title,
      description: session.description,
      mode: session.mode,
    })
  );
}

export async function persistMessageWithSessionMetadata({
  db,
  message,
  sessionId,
  nextSession,
}: {
  db: MessageMetadataDatabase;
  message: ChatMessage;
  sessionId: string;
  nextSession: ChatSession;
}): Promise<boolean> {
  if (!(await persistUserMessage(db, message, sessionId))) return false;
  if (await persistSessionMetadata(db, nextSession)) return true;

  await persistMessageDeletion(db, message.id);
  return false;
}

export async function persistPlanStepsWithSessionMetadata({
  db,
  messageId,
  nextPlanSteps,
  previousPlanSteps,
  nextSession,
}: {
  db: PlanMetadataDatabase;
  messageId: string;
  nextPlanSteps: PlanStep[];
  previousPlanSteps: PlanStep[];
  nextSession: ChatSession;
}): Promise<boolean> {
  if (!(await persistPlanSteps(db, messageId, nextPlanSteps))) return false;
  if (await persistSessionMetadata(db, nextSession)) return true;

  await persistPlanSteps(db, messageId, previousPlanSteps);
  return false;
}

async function restoreRegeneratedMessages({
  db,
  originalMessage,
  messagesToRestore,
  sessionId,
}: {
  db: MessageCreator & MessageEditor;
  originalMessage: ChatMessage;
  messagesToRestore: ChatMessage[];
  sessionId: string;
}): Promise<boolean> {
  const restoredContent = await persistMessageContent(
    db,
    originalMessage.id,
    originalMessage.content
  );
  const restoredMessages = await Promise.all(
    messagesToRestore.map((message) => persistAssistantMessage(db, message, sessionId))
  );
  return restoredContent && restoredMessages.every(Boolean);
}

/**
 * Persists the message replacement and removal part of regeneration before exposing it.
 * The IPC API is not transactional, so a rejected delete triggers best-effort compensation.
 */
export async function deleteMessagesForRegeneration({
  db,
  originalMessage,
  replacementContent,
  messagesToDelete,
  sessionId,
}: {
  db: RegenerationDatabase;
  originalMessage: ChatMessage;
  replacementContent: string;
  messagesToDelete: ChatMessage[];
  sessionId: string;
}): Promise<boolean> {
  if (!(await persistMessageContent(db, originalMessage.id, replacementContent))) return false;

  const removed: ChatMessage[] = [];
  for (const message of messagesToDelete) {
    if (await persistMessageDeletion(db, message.id)) {
      removed.push(message);
      continue;
    }

    await restoreRegeneratedMessages({
      db,
      originalMessage,
      messagesToRestore: removed,
      sessionId,
    });
    return false;
  }

  return true;
}

export async function persistRegeneratedTurnWithSessionMetadata({
  db,
  originalMessage,
  replacementContent,
  messagesToDelete,
  sessionId,
  nextSession,
}: {
  db: RegenerationDatabase;
  originalMessage: ChatMessage;
  replacementContent: string;
  messagesToDelete: ChatMessage[];
  sessionId: string;
  nextSession: ChatSession;
}): Promise<boolean> {
  if (
    !(await deleteMessagesForRegeneration({
      db,
      originalMessage,
      replacementContent,
      messagesToDelete,
      sessionId,
    }))
  ) {
    return false;
  }
  if (await persistSessionMetadata(db, nextSession)) return true;

  await restoreRegeneratedMessages({
    db,
    originalMessage,
    messagesToRestore: messagesToDelete,
    sessionId,
  });
  return false;
}
