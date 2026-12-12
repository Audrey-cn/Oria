import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  initializeSchema,
  reconcileInterruptedRuntimeTurns,
} from '@electron/services/database-schema';

describe('thread runtime startup recovery', () => {
  it('durably closes orphaned in-progress turns as interrupted and is idempotent', () => {
    const db = new Database(':memory:');
    initializeSchema(db);
    db.prepare(
      "INSERT INTO sessions (id, title, description, updated_at, mode) VALUES ('thread-1', 'Thread', '', ?, 'code')"
    ).run('2026-08-01T08:00:00.000Z');
    const insert = db.prepare(`
      INSERT INTO runtime_events (id, session_id, event_json, timestamp, created_at)
      VALUES (?, 'thread-1', ?, ?, ?)
    `);
    insert.run(
      'start-orphan',
      JSON.stringify({ type: 'turn.start', turnId: 'turn-orphan', at: '2026-08-01T08:00:00.000Z' }),
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T08:00:00.000Z'
    );
    insert.run(
      'start-complete',
      JSON.stringify({
        type: 'turn.start',
        turnId: 'turn-complete',
        at: '2026-08-01T08:01:00.000Z',
      }),
      '2026-08-01T08:01:00.000Z',
      '2026-08-01T08:01:00.000Z'
    );
    insert.run(
      'complete',
      JSON.stringify({ type: 'turn.completed', turnId: 'turn-complete', stopReason: 'stop' }),
      '2026-08-01T08:02:00.000Z',
      '2026-08-01T08:02:00.000Z'
    );

    expect(reconcileInterruptedRuntimeTurns(db)).toBe(1);
    expect(reconcileInterruptedRuntimeTurns(db)).toBe(0);
    const recovered = db
      .prepare(
        "SELECT event_json FROM runtime_events WHERE id LIKE 'runtime:startup-interrupted:%'"
      )
      .all() as Array<{ event_json: string }>;
    expect(recovered.map((row) => JSON.parse(row.event_json))).toEqual([
      expect.objectContaining({
        type: 'turn.completed',
        turnId: 'turn-orphan',
        stopReason: 'interrupted',
      }),
    ]);
    db.close();
  });
});
