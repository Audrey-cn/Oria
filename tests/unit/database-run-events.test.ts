import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { MAX_PERSISTED_EVENTS_PER_SESSION } from '@electron/services/database';
import { initializeSchema } from '@electron/services/database-schema';
import type { RunEventDB } from '@electron/services/database-types';

const databaseTestState = vi.hoisted(() => ({
  userDataPath: `/tmp/new-cc-run-events-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => databaseTestState.userDataPath,
    whenReady: () => Promise.resolve(),
  },
}));

describe('DatabaseService event journals', () => {
  it('invalidates App Protocol after successful thread facts change', async () => {
    const { subscribeAppProtocolInvalidations } =
      await import('@electron/shared/app-protocol-signals');
    const { databaseService } = await import('@electron/services/database');
    const sessionId = 'app-protocol-database-invalidation';
    const invalidations: Array<{ kind: string; sessionId?: string }> = [];
    const dispose = subscribeAppProtocolInvalidations((event) => invalidations.push(event));
    const timestamp = '2026-08-01T00:00:00.000Z';

    try {
      await databaseService.createSession({
        id: sessionId,
        title: 'Protocol invalidation',
        description: '',
        mode: 'code',
      });
      expect(invalidations.at(-1)).toEqual({ kind: 'thread-data', sessionId });

      invalidations.length = 0;
      await databaseService.appendRunEvents(sessionId, [
        {
          id: 'display-only',
          session_id: sessionId,
          event_json: JSON.stringify({ kind: 'tool', status: 'complete' }),
          timestamp,
          created_at: timestamp,
        },
      ]);
      expect(invalidations).toEqual([]);

      await databaseService.appendRunEvents(sessionId, [
        {
          id: 'usage-evidence',
          session_id: sessionId,
          event_json: JSON.stringify({ runId: 'run-1', tokenUsage: { totalTokens: 10 } }),
          timestamp,
          created_at: timestamp,
        },
      ]);
      expect(invalidations).toEqual([{ kind: 'thread-data', sessionId }]);

      invalidations.length = 0;
      await databaseService.appendRuntimeEvents(sessionId, [
        {
          id: 'runtime-turn-start',
          session_id: sessionId,
          event_json: JSON.stringify({ type: 'turn.start', turnId: 'run-1' }),
          timestamp,
          created_at: timestamp,
        },
      ]);
      expect(invalidations).toEqual([{ kind: 'thread-data', sessionId }]);

      await databaseService.deleteSession(sessionId);
      expect(invalidations.at(-1)).toEqual({ kind: 'thread-data', sessionId });
    } finally {
      dispose();
    }
  });

  it('repairs a missing display terminal from the authoritative completed runtime event on restart', () => {
    const db = new Database(':memory:');
    try {
      initializeSchema(db as never);
      const sessionId = 'completed-runtime-with-missing-display-terminal';
      const runId = 'run-completed-before-restart';
      db.prepare('INSERT INTO sessions (id, title, updated_at) VALUES (?, ?, ?)').run(
        sessionId,
        'Completed task',
        '2026-07-23T07:14:46.095Z'
      );
      db.prepare(
        'INSERT INTO run_events (id, session_id, event_json, timestamp, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(
        'event:run-start',
        sessionId,
        JSON.stringify({
          schemaVersion: 1,
          id: 'run-start',
          sessionId,
          eventType: 'run:start',
          runId,
          kind: 'thinking',
          title: 'Working on task',
          status: 'running',
          timestamp: '2026-07-23T07:09:44.707Z',
        }),
        '2026-07-23T07:09:44.707Z',
        '2026-07-23T07:09:44.707Z'
      );
      db.prepare(
        'INSERT INTO runtime_events (id, session_id, event_json, timestamp, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(
        'runtime-turn-completed',
        sessionId,
        JSON.stringify({
          type: 'turn.completed',
          turnId: runId,
          text: 'Finished output',
          stopReason: 'stop',
          seq: 2811,
          at: '2026-07-23T07:14:46.010Z',
        }),
        '2026-07-23T07:14:46.010Z',
        '2026-07-23T07:14:46.010Z'
      );

      initializeSchema(db as never);

      const recovered = db
        .prepare(
          `SELECT event_json FROM run_events
           WHERE session_id = ?
             AND json_extract(event_json, '$.runId') = ?
             AND json_extract(event_json, '$.eventType') = 'run:complete'`
        )
        .get(sessionId, runId) as { event_json: string } | undefined;
      expect(recovered && JSON.parse(recovered.event_json)).toMatchObject({
        sessionId,
        runId,
        eventType: 'run:complete',
        kind: 'done',
        status: 'complete',
      });
    } finally {
      db.close();
    }
  });

  it.each(['error', 'tool_storm'])(
    'repairs failed runtime stop reason %s as an error display terminal',
    (stopReason) => {
      const db = new Database(':memory:');
      try {
        initializeSchema(db as never);
        const sessionId = `failed-runtime-${stopReason}`;
        const runId = `run-${stopReason}`;
        const timestamp = '2026-08-01T00:00:00.000Z';
        db.prepare('INSERT INTO sessions (id, title, updated_at) VALUES (?, ?, ?)').run(
          sessionId,
          'Failed task',
          timestamp
        );
        db.prepare(
          'INSERT INTO run_events (id, session_id, event_json, timestamp, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(
          `event:start:${stopReason}`,
          sessionId,
          JSON.stringify({ eventType: 'run:start', runId, status: 'running' }),
          timestamp,
          timestamp
        );
        db.prepare(
          'INSERT INTO runtime_events (id, session_id, event_json, timestamp, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(
          `runtime:terminal:${stopReason}`,
          sessionId,
          JSON.stringify({ type: 'turn.completed', turnId: runId, stopReason, at: timestamp }),
          timestamp,
          timestamp
        );

        initializeSchema(db as never);

        const record = db
          .prepare(
            `SELECT event_json FROM run_events
             WHERE session_id = ?
               AND json_extract(event_json, '$.runId') = ?
               AND json_extract(event_json, '$.eventType') = 'run:complete'`
          )
          .get(sessionId, runId) as { event_json: string } | undefined;
        expect(record && JSON.parse(record.event_json)).toMatchObject({
          runId,
          kind: 'error',
          status: 'error',
        });
      } finally {
        db.close();
      }
    }
  );

  it.each(['max_steps', 'max_tokens'])(
    'repairs budget stop reason %s as a completed limited terminal',
    (stopReason) => {
      const db = new Database(':memory:');
      try {
        initializeSchema(db as never);
        const sessionId = `limited-runtime-${stopReason}`;
        const runId = `run-${stopReason}`;
        const timestamp = '2026-08-01T00:00:00.000Z';
        db.prepare('INSERT INTO sessions (id, title, updated_at) VALUES (?, ?, ?)').run(
          sessionId,
          'Limited task',
          timestamp
        );
        db.prepare(
          'INSERT INTO run_events (id, session_id, event_json, timestamp, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(
          `event:start:${stopReason}`,
          sessionId,
          JSON.stringify({ eventType: 'run:start', runId, status: 'running' }),
          timestamp,
          timestamp
        );
        db.prepare(
          'INSERT INTO runtime_events (id, session_id, event_json, timestamp, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(
          `runtime:terminal:${stopReason}`,
          sessionId,
          JSON.stringify({ type: 'turn.completed', turnId: runId, stopReason, at: timestamp }),
          timestamp,
          timestamp
        );

        initializeSchema(db as never);

        const record = db
          .prepare(
            `SELECT event_json FROM run_events
             WHERE session_id = ?
               AND json_extract(event_json, '$.runId') = ?
               AND json_extract(event_json, '$.eventType') = 'run:complete'`
          )
          .get(sessionId, runId) as { event_json: string } | undefined;
        expect(record && JSON.parse(record.event_json)).toMatchObject({
          runId,
          kind: 'done',
          title: 'Partial response ready',
          status: 'complete',
          executionStatus: 'completed',
          outcomeStatus: 'budget_limited',
        });
      } finally {
        db.close();
      }
    }
  );

  it.each(['aborted', 'interrupted'])(
    'repairs runtime stop reason %s as an interrupted cancellation terminal',
    (stopReason) => {
      const db = new Database(':memory:');
      try {
        initializeSchema(db as never);
        const sessionId = `interrupted-runtime-${stopReason}`;
        const runId = `run-${stopReason}`;
        const timestamp = '2026-08-01T00:00:00.000Z';
        db.prepare('INSERT INTO sessions (id, title, updated_at) VALUES (?, ?, ?)').run(
          sessionId,
          'Interrupted task',
          timestamp
        );
        db.prepare(
          'INSERT INTO run_events (id, session_id, event_json, timestamp, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(
          `event:start:${stopReason}`,
          sessionId,
          JSON.stringify({ eventType: 'run:start', runId, status: 'running' }),
          timestamp,
          timestamp
        );
        db.prepare(
          'INSERT INTO runtime_events (id, session_id, event_json, timestamp, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(
          `runtime:terminal:${stopReason}`,
          sessionId,
          JSON.stringify({ type: 'turn.completed', turnId: runId, stopReason, at: timestamp }),
          timestamp,
          timestamp
        );

        initializeSchema(db as never);

        const record = db
          .prepare(
            `SELECT event_json FROM run_events
             WHERE session_id = ?
               AND json_extract(event_json, '$.runId') = ?
               AND json_extract(event_json, '$.eventType') = 'run:cancelled'`
          )
          .get(sessionId, runId) as { event_json: string } | undefined;
        expect(record && JSON.parse(record.event_json)).toMatchObject({
          runId,
          eventType: 'run:cancelled',
          kind: 'cancelled',
          status: 'error',
          executionStatus: 'interrupted',
          outcomeStatus: 'partial',
        });
      } finally {
        db.close();
      }
    }
  );

  it('isolates raw runtime events from display run events and retains each journal independently', async () => {
    const { databaseService } = await import('@electron/services/database');
    const sessionId = 'run-event-session';
    await databaseService.createSession({
      id: sessionId,
      title: 'Run events',
      description: '',
      mode: 'code',
    });
    const timestamp = '2026-07-22T00:00:00.000Z';
    const records: RunEventDB[] = Array.from(
      { length: MAX_PERSISTED_EVENTS_PER_SESSION + 20 },
      (_, index) => ({
        id: `event-${index}`,
        session_id: sessionId,
        event_json: JSON.stringify({ type: 'assistant.delta', text: String(index) }),
        timestamp,
        created_at: timestamp,
      })
    );

    await databaseService.appendRuntimeEvents(sessionId, records);
    await databaseService.appendRunEvents(sessionId, [
      {
        id: 'activity-1',
        session_id: sessionId,
        event_json: JSON.stringify({ id: 'activity-1', kind: 'tool' }),
        timestamp,
        created_at: timestamp,
      },
    ]);
    const stored = await databaseService.getRuntimeEventsBySessionId(sessionId);
    const activity = await databaseService.getRunEventsBySessionId(sessionId);

    expect(stored.map((event) => event.id)).toEqual(
      Array.from({ length: MAX_PERSISTED_EVENTS_PER_SESSION }, (_, index) => `event-${index + 20}`)
    );
    expect(activity.map((event) => event.id)).toEqual(['activity-1']);

    await databaseService.appendRunEvents(
      sessionId,
      Array.from({ length: 100 }, (_, index) => ({
        id: 'stream:run-1:message-1',
        session_id: sessionId,
        event_json: JSON.stringify({ id: `delta-${index}`, content: String(index) }),
        timestamp,
        created_at: timestamp,
      }))
    );
    const updatedActivity = await databaseService.getRunEventsBySessionId(sessionId);

    expect(updatedActivity.map((event) => event.id)).toEqual([
      'activity-1',
      'stream:run-1:message-1',
    ]);
    expect(JSON.parse(updatedActivity[1].event_json)).toMatchObject({
      id: 'delta-99',
      content: '99',
    });
  });

  it('rejects a late display event after its session was deleted', async () => {
    const { databaseService } = await import('@electron/services/database');
    const sessionId = 'deleted-run-event-session';
    const timestamp = '2026-07-28T02:00:00.000Z';
    await databaseService.createSession({
      id: sessionId,
      title: 'Deleted run events',
      description: '',
      mode: 'code',
    });
    await databaseService.deleteSession(sessionId);

    await expect(
      databaseService.appendRunEvents(sessionId, [
        {
          id: 'late-event',
          session_id: sessionId,
          event_json: JSON.stringify({ id: 'late-event', kind: 'tool' }),
          timestamp,
          created_at: timestamp,
        },
      ])
    ).rejects.toThrow('Session not found');

    await expect(databaseService.getRunEventsBySessionId(sessionId)).resolves.toEqual([]);
  });
});
