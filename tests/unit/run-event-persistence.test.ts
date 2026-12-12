import { describe, expect, it, vi } from 'vitest';
import { persistRunEventBeforeBroadcast } from '@electron/modules/agent-bridge/run-event-persistence';
import type { AgentRunEventPayload } from '@electron/modules/agent-bridge/types';

const event: AgentRunEventPayload & { id: string; sessionId: string; timestamp: string } = {
  schemaVersion: 1,
  sessionId: 'session-1',
  id: 'event-1',
  timestamp: '2026-07-28T00:00:00.000Z',
  eventType: 'run:step:complete',
  runId: 'run-1',
  stepId: 'step-1',
  order: 1,
  kind: 'tool',
  title: 'Read file',
  status: 'complete',
};

describe('run-event main persistence', () => {
  it('broadcasts a fallback event after main persistence rejects', async () => {
    const appendRunEvents = vi.fn().mockRejectedValue(new Error('database unavailable'));
    const broadcast = vi.fn();

    await persistRunEventBeforeBroadcast({
      sessionId: event.sessionId,
      event,
      record: {
        id: event.id,
        session_id: event.sessionId,
        event_json: JSON.stringify(event),
        timestamp: event.timestamp,
        created_at: event.timestamp,
      },
      appendRunEvents,
      broadcast,
    });

    expect(broadcast).toHaveBeenCalledWith({ ...event, mainPersistence: 'fallback' });
  });
});
