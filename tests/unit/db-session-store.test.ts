import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeEvent } from '@oria/agent-core';

const databaseMocks = vi.hoisted(() => ({
  createMessage: vi.fn(),
  appendRunEvents: vi.fn(),
  appendRuntimeEvents: vi.fn(),
  replaceRunEvents: vi.fn(),
}));

vi.mock('@electron/services/database', () => ({
  databaseService: {
    getMessagesBySessionId: vi.fn(async () => []),
    createMessage: databaseMocks.createMessage,
    appendRunEvents: databaseMocks.appendRunEvents,
    appendRuntimeEvents: databaseMocks.appendRuntimeEvents,
    replaceRunEvents: databaseMocks.replaceRunEvents,
  },
}));

import { DbSessionStore } from '@electron/core/adapters/db-session-store';

describe('DbSessionStore runtime events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('appends an event batch with one incremental database call', async () => {
    const store = new DbSessionStore();
    const events: RuntimeEvent[] = [
      { type: 'assistant.delta', text: 'a', seq: 1 },
      { type: 'assistant.delta', text: 'b', seq: 2 },
      { type: 'turn.completed', turnId: 't', text: 'ab', stopReason: 'stop', seq: 3 },
    ];

    await store.appendEvents('thread-1', events);

    expect(databaseMocks.appendRuntimeEvents).toHaveBeenCalledTimes(1);
    expect(databaseMocks.appendRuntimeEvents).toHaveBeenCalledWith(
      'thread-1',
      expect.arrayContaining([
        expect.objectContaining({ session_id: 'thread-1', event_json: JSON.stringify(events[0]) }),
        expect.objectContaining({ session_id: 'thread-1', event_json: JSON.stringify(events[2]) }),
      ])
    );
    expect(databaseMocks.appendRunEvents).not.toHaveBeenCalled();
    expect(databaseMocks.replaceRunEvents).not.toHaveBeenCalled();
  });

  it('does not persist reasoning-only items as blank assistant messages', async () => {
    const store = new DbSessionStore();

    await store.appendItem('thread-1', {
      type: 'assistant_text',
      id: 'reasoning-only',
      text: '',
      reasoning: 'I need to inspect the file first.',
    });

    expect(databaseMocks.createMessage).not.toHaveBeenCalled();
  });
});
