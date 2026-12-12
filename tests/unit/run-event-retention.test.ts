import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunEvent } from '../../src/entities/run';
import {
  isRunEventPersistenceReady,
  runEventReadFailureState,
  retainRunEventsForPersistence,
} from '../../src/modules/chat-shell/hooks/useAgentActivity';
import * as runActivityPersistence from '../../src/modules/chat-shell/hooks/useAgentActivity';

function event(overrides: Partial<AgentRunEvent> & Pick<AgentRunEvent, 'id'>): AgentRunEvent {
  return {
    sessionId: 'session-1',
    eventType: 'run:step:update',
    kind: 'thinking',
    title: 'Thinking',
    status: 'running',
    timestamp: new Date('2026-06-09T00:00:00.000Z'),
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(globalThis, 'window');
});

describe('run event retention', () => {
  it('marks a failed initial Timeline read as error and a failed refresh with last-good as stale', () => {
    expect(runEventReadFailureState(false, new Error('database offline'))).toEqual({
      status: 'error',
      error: 'database offline',
    });
    expect(runEventReadFailureState(true, new Error('refresh failed'))).toEqual({
      status: 'stale',
      error: 'refresh failed',
    });
  });

  it('flushes events received while the database snapshot is still hydrating', () => {
    expect(isRunEventPersistenceReady('session-1', '')).toBe(false);
    expect(isRunEventPersistenceReady('session-1', 'session-1')).toBe(true);
    expect(isRunEventPersistenceReady('session-1', 'session-2')).toBe(false);
  });

  it('selects only changed records and keeps a stable id for streaming updates', () => {
    const selectChanged = (
      runActivityPersistence as unknown as {
        selectChangedRunEventRecords: (
          events: AgentRunEvent[],
          fingerprints: Map<string, string>
        ) => Array<{ id: string; event_json: string }>;
      }
    ).selectChangedRunEventRecords;
    const fingerprints = new Map<string, string>();
    const first = event({
      id: 'delta-1',
      runId: 'run-1',
      stepId: 'message',
      kind: 'assistant',
      turnItem: {
        itemId: 'message',
        type: 'assistant-message',
        phase: 'delta',
        status: 'running',
        content: 'a',
      },
    });
    const second = { ...first, id: 'delta-2', turnItem: { ...first.turnItem, content: 'ab' } };

    const initial = selectChanged([first], fingerprints);
    const unchanged = selectChanged([first], fingerprints);
    const updated = selectChanged([second], fingerprints);

    expect(initial).toHaveLength(1);
    expect(unchanged).toHaveLength(0);
    expect(updated).toHaveLength(1);
    expect(updated[0].id).toBe(initial[0].id);
    expect(JSON.parse(updated[0].event_json)).toMatchObject({ id: 'delta-2' });
  });

  it('does not re-persist a renderer event that the main process already stored', () => {
    const fingerprints = new Map<string, string>();
    const incoming = event({
      id: 'main-event',
      kind: 'tool',
      title: 'Read file',
    });
    const local = event({ id: 'local-event', kind: 'tool', title: 'Run local action' });

    runActivityPersistence.markIncomingRunEventPersisted(fingerprints, incoming, 'persisted');

    expect(runActivityPersistence.selectChangedRunEventRecords([incoming], fingerprints)).toEqual(
      []
    );
    expect(
      runActivityPersistence.selectChangedRunEventRecords([incoming, local], fingerprints)
    ).toHaveLength(1);
  });

  it('persists a fallback event when main-process persistence failed', () => {
    const fingerprints = new Map<string, string>();
    const incoming = event({
      id: 'fallback-event',
      kind: 'tool',
      title: 'Read file',
    });

    runActivityPersistence.markIncomingRunEventPersisted(fingerprints, incoming, 'fallback');

    expect(
      runActivityPersistence.selectChangedRunEventRecords([incoming], fingerprints)
    ).toHaveLength(1);
  });

  it('suppresses a current-session fallback duplicate delegated to the global owner', () => {
    const fingerprints = new Map<string, string>();
    const incoming = event({ id: 'fallback-owned-globally', kind: 'tool', title: 'Read file' });

    runActivityPersistence.markIncomingRunEventDelegatedToGlobalPersistence(
      fingerprints,
      incoming,
      'fallback'
    );

    expect(runActivityPersistence.selectChangedRunEventRecords([incoming], fingerprints)).toEqual(
      []
    );
  });

  it('retries one transient append failure without waiting for another render', async () => {
    vi.useFakeTimers();
    const appendRunEvents = vi
      .fn()
      .mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValueOnce(true);
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { database: { appendRunEvents } } },
    });
    const writeRecords = (
      runActivityPersistence as unknown as {
        writeDatabaseRunEvents: (
          sessionId: string,
          records: Array<{ id: string; event_json: string; timestamp: string }>
        ) => Promise<boolean>;
      }
    ).writeDatabaseRunEvents;

    const pending = writeRecords('session-1', [
      { id: 'event-1', event_json: '{}', timestamp: '2026-07-22T00:00:00.000Z' },
    ]);
    await vi.advanceTimersByTimeAsync(100);

    await expect(pending).resolves.toBe(true);
    expect(appendRunEvents).toHaveBeenCalledTimes(2);
  });

  it('keeps tool and terminal events when assistant deltas exceed the storage cap', () => {
    const toolEvents = [
      event({
        id: 'tool-read',
        eventType: 'run:step:complete',
        kind: 'tool',
        title: 'read_files',
        toolName: 'read_files',
        timestamp: new Date('2026-06-09T00:00:01.000Z'),
      }),
      event({
        id: 'tool-shell',
        eventType: 'run:step:complete',
        kind: 'tool',
        title: 'run_commands',
        toolName: 'run_commands',
        timestamp: new Date('2026-06-09T00:00:02.000Z'),
      }),
      event({
        id: 'run-complete',
        eventType: 'run:complete',
        kind: 'done',
        title: 'Response ready',
        status: 'complete',
        timestamp: new Date('2026-06-09T00:00:03.000Z'),
      }),
    ];
    const assistantDeltas = Array.from({ length: 40 }, (_, index) =>
      event({
        id: `assistant-${index}`,
        runId: 'run-1',
        stepId: `message-${index}`,
        kind: 'assistant',
        title: 'Assistant response',
        turnItem: {
          itemId: `message-${index}`,
          type: 'assistant-message',
          phase: 'delta',
          status: 'running',
          title: 'Assistant response',
          content: `token ${index}`,
        },
        timestamp: new Date(Date.UTC(2026, 5, 9, 0, 1, index)),
      })
    );

    const retained = retainRunEventsForPersistence([...toolEvents, ...assistantDeltas], 10);

    expect(retained).toHaveLength(10);
    expect(retained.map((item) => item.id)).toEqual(
      expect.arrayContaining(['tool-read', 'tool-shell', 'run-complete'])
    );
  });

  it('keeps structured artifact events when assistant deltas exceed the storage cap', () => {
    const artifact = event({
      id: 'artifact-report',
      runId: 'run-1',
      stepId: 'artifact-report',
      eventType: 'run:tool-result',
      kind: 'artifact',
      title: 'report.txt',
      result: '/tmp/report.txt',
      status: 'complete',
    });
    const deltas = Array.from({ length: 40 }, (_, index) =>
      event({
        id: `delta-${index}`,
        runId: 'run-1',
        stepId: `message-${index}`,
        kind: 'assistant',
        title: 'Assistant response',
        turnItem: { itemId: `message-${index}`, type: 'assistant-message', phase: 'delta' },
        timestamp: new Date(Date.UTC(2026, 5, 9, 0, 1, index)),
      })
    );

    const retained = retainRunEventsForPersistence([artifact, ...deltas], 10);

    expect(retained.map((item) => item.id)).toContain('artifact-report');
  });

  it('keeps only the latest streaming update for the same turn item', () => {
    const retained = retainRunEventsForPersistence(
      Array.from({ length: 12 }, (_, index) =>
        event({
          id: `assistant-${index}`,
          runId: 'run-1',
          stepId: 'message',
          kind: 'assistant',
          title: 'Assistant response',
          turnItem: {
            itemId: 'message',
            type: 'assistant-message',
            phase: 'delta',
            status: 'running',
            title: 'Assistant response',
            content: `content ${index}`,
          },
          timestamp: new Date(Date.UTC(2026, 5, 9, 0, 0, index)),
        })
      ),
      10
    );

    expect(retained).toHaveLength(1);
    expect(retained[0]?.id).toBe('assistant-11');
    expect(retained[0]?.turnItem?.content).toBe('content 11');
  });
});
