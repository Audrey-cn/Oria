import { describe, expect, it, vi } from 'vitest';
import type { AgentRunEvent } from '../../src/entities/run';
import { persistFallbackRunEventForActiveSession } from '../../src/features/run-activity';

function fallbackEvent(sessionId: string): AgentRunEvent {
  return {
    id: 'fallback-tool-event',
    sessionId,
    eventType: 'run:step:complete',
    runId: 'run-1',
    stepId: 'step-1',
    order: 1,
    kind: 'tool',
    title: 'Read file',
    status: 'complete',
    timestamp: new Date('2026-07-28T00:00:00.000Z'),
  };
}

describe('fallback run-event persistence', () => {
  it('persists a fallback event for an active background session after a session switch', async () => {
    const appendRunEvents = vi.fn().mockResolvedValue(true);

    await persistFallbackRunEventForActiveSession({
      activeSessionIds: new Set(['current-session', 'background-session']),
      event: fallbackEvent('background-session'),
      mainPersistence: 'fallback',
      appendRunEvents,
    });

    expect(appendRunEvents).toHaveBeenCalledWith('background-session', [
      expect.objectContaining({
        id: 'event:fallback-tool-event',
        session_id: 'background-session',
      }),
    ]);
  });

  it('does not persist a fallback event after its session leaves the active membership', async () => {
    const appendRunEvents = vi.fn().mockResolvedValue(true);

    await persistFallbackRunEventForActiveSession({
      activeSessionIds: new Set(['current-session']),
      event: fallbackEvent('removed-session'),
      mainPersistence: 'fallback',
      appendRunEvents,
    });

    expect(appendRunEvents).not.toHaveBeenCalled();
  });

  it('does not persist an event without a fallback delivery marker', async () => {
    const appendRunEvents = vi.fn().mockResolvedValue(true);

    await persistFallbackRunEventForActiveSession({
      activeSessionIds: new Set(['background-session']),
      event: fallbackEvent('background-session'),
      mainPersistence: undefined,
      appendRunEvents,
    });

    expect(appendRunEvents).not.toHaveBeenCalled();
  });
});
