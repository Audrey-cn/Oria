import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../src/entities/session';
import type { ChatSession } from '../../src/entities/session';
import {
  deleteMessagesForRegeneration,
  persistAssistantMessage,
  persistMessageWithSessionMetadata,
  persistMessageContent,
  persistMessageDeletion,
  persistPlanStepsWithSessionMetadata,
  persistPlanSteps,
  persistRegeneratedTurnWithSessionMetadata,
  persistSessionMetadata,
  persistUserMessage,
  rebaseSessionUpdate,
  resolvePersistedPlanFailureSession,
} from '../../src/modules/chat-shell/hooks/sessionMessagePersistence';

function message(id: string, content = `content for ${id}`): ChatMessage {
  return {
    id,
    role: 'assistant',
    content,
    timestamp: new Date('2026-07-28T00:00:00.000Z'),
  };
}

function session(id = 'session'): ChatSession {
  return {
    id,
    title: 'Session',
    description: 'Before',
    mode: 'auto',
    updatedAt: new Date('2026-07-28T00:00:00.000Z'),
    messages: [],
  };
}

describe('session message persistence', () => {
  it('does not treat a rejected user-message write as persisted', async () => {
    const db = { createMessage: vi.fn(async () => false) };

    await expect(persistUserMessage(db, message('user'), 'session')).resolves.toBe(false);
  });

  it('does not treat a rejected assistant-message write as persisted', async () => {
    const db = { createMessage: vi.fn(async () => false) };

    await expect(persistAssistantMessage(db, message('assistant'), 'session')).resolves.toBe(false);
  });

  it('does not treat a rejected content update as persisted', async () => {
    const db = { updateMessage: vi.fn(async () => false) };

    await expect(persistMessageContent(db, 'message', 'changed')).resolves.toBe(false);
  });

  it('does not treat a rejected message deletion as persisted', async () => {
    const db = { deleteMessage: vi.fn(async () => false) };

    await expect(persistMessageDeletion(db, 'message')).resolves.toBe(false);
  });

  it('does not treat a rejected plan-step update as persisted', async () => {
    const db = { updateMessagePlanSteps: vi.fn(async () => false) };

    await expect(persistPlanSteps(db, 'plan', [])).resolves.toBe(false);
  });

  it('does not treat a rejected session-metadata update as persisted', async () => {
    const db = { updateSession: vi.fn(async () => false) };

    await expect(persistSessionMetadata(db, session())).resolves.toBe(false);
  });

  it('does not expose a thrown session-metadata update as persisted', async () => {
    const db = {
      updateSession: vi.fn(async () => {
        throw new Error('database unavailable');
      }),
    };

    await expect(persistSessionMetadata(db, session())).resolves.toBe(false);
  });

  it('compensates a message write when its session metadata cannot be persisted', async () => {
    const outgoing = message('user');
    const db = {
      createMessage: vi.fn(async () => true),
      updateSession: vi.fn(async () => false),
      deleteMessage: vi.fn(async () => true),
    };

    const persisted = await persistMessageWithSessionMetadata({
      db,
      message: outgoing,
      sessionId: 'session',
      nextSession: session(),
    });

    expect(persisted).toBe(false);
    expect(db.deleteMessage).toHaveBeenCalledWith(outgoing.id);
  });

  it('restores prior plan steps when metadata persistence rejects the plan transition', async () => {
    const previousPlanSteps = [{ id: 'step', description: 'Before', completed: false }];
    const nextPlanSteps = [
      { id: 'step', description: 'After', completed: false, inProgress: true },
    ];
    const db = {
      updateMessagePlanSteps: vi.fn(async () => true),
      updateSession: vi.fn(async () => false),
    };

    const persisted = await persistPlanStepsWithSessionMetadata({
      db,
      messageId: 'plan',
      nextPlanSteps,
      previousPlanSteps,
      nextSession: session(),
    });

    expect(persisted).toBe(false);
    expect(db.updateMessagePlanSteps).toHaveBeenNthCalledWith(1, 'plan', nextPlanSteps);
    expect(db.updateMessagePlanSteps).toHaveBeenNthCalledWith(2, 'plan', previousPlanSteps);
  });

  it('compensates a partially deleted regenerated turn and reports failure', async () => {
    const original = message('user', 'before');
    const deleted = message('assistant', 'old answer');
    const rejected = message('tool', 'old tool output');
    const db = {
      updateMessage: vi.fn(async () => true),
      deleteMessage: vi.fn(async (id: string) => id !== rejected.id),
      createMessage: vi.fn(async () => true),
    };

    const persisted = await deleteMessagesForRegeneration({
      db,
      originalMessage: original,
      replacementContent: 'after',
      messagesToDelete: [deleted, rejected],
      sessionId: 'session',
    });

    expect(persisted).toBe(false);
    expect(db.updateMessage).toHaveBeenNthCalledWith(1, original.id, 'after');
    expect(db.updateMessage).toHaveBeenNthCalledWith(2, original.id, 'before');
    expect(db.createMessage).toHaveBeenCalledWith(deleted, 'session');
  });

  it('restores regenerated messages when session metadata persistence is rejected', async () => {
    const original = message('user', 'before');
    const deleted = message('assistant', 'old answer');
    const db = {
      updateMessage: vi.fn(async () => true),
      deleteMessage: vi.fn(async () => true),
      createMessage: vi.fn(async () => true),
      updateSession: vi.fn(async () => false),
    };

    const persisted = await persistRegeneratedTurnWithSessionMetadata({
      db,
      originalMessage: original,
      replacementContent: 'after',
      messagesToDelete: [deleted],
      sessionId: 'session',
      nextSession: session(),
    });

    expect(persisted).toBe(false);
    expect(db.updateMessage).toHaveBeenNthCalledWith(2, original.id, original.content);
    expect(db.createMessage).toHaveBeenCalledWith(deleted, 'session');
  });

  it('keeps the last durable plan state when failed plan steps cannot be persisted', () => {
    const committed = { ...session(), mode: 'act' as const, description: 'Running' };
    const failed = { ...committed, description: 'Failed' };

    expect(resolvePersistedPlanFailureSession(committed, failed, false)).toBe(committed);
    expect(resolvePersistedPlanFailureSession(committed, failed, true)).toBe(failed);
  });

  it('rebases an asynchronous response without clobbering a concurrent rename, mode, or message', () => {
    const base = {
      ...session(),
      messages: [message('user', 'Question')],
    };
    const concurrent = {
      ...base,
      title: 'Renamed while waiting',
      mode: 'ask' as const,
      messages: [...base.messages, message('concurrent', 'A concurrent note')],
    };
    const next = {
      ...base,
      description: 'Assistant responded',
      messages: [...base.messages, message('assistant', 'Answer')],
    };

    const rebased = rebaseSessionUpdate(base, concurrent, next);

    expect(rebased.title).toBe('Renamed while waiting');
    expect(rebased.mode).toBe('ask');
    expect(rebased.description).toBe('Assistant responded');
    expect(rebased.messages.map((item) => item.id)).toEqual(['user', 'concurrent', 'assistant']);
  });
});
