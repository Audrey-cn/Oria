import type Database from 'better-sqlite3';
import { redactSecretsDeep } from '../../shared/secret-redaction';
import {
  initializeDaemonSyncSchema,
  type DaemonEventKind,
  type DaemonOriginChannel,
} from './schema';

export interface AppendDaemonEvent {
  kind: DaemonEventKind;
  sessionId: string;
  originChannel: DaemonOriginChannel;
  externalThreadId?: string | null;
  botId?: string | null;
  payload: unknown;
}

export interface DaemonEventReceipt {
  seq: number;
  ts: number;
}

export interface DaemonEvent extends DaemonEventReceipt {
  kind: DaemonEventKind;
  sessionId: string;
  originChannel: DaemonOriginChannel;
  externalThreadId: string | null;
  payload: unknown;
}

export interface DaemonCatchUp {
  events: DaemonEvent[];
  /** Overall high-water mark. For another page, resume from the last returned event. */
  latestSeq: number;
  truncated: boolean;
  unreadBySession: Record<string, number>;
}

interface EventRow extends Omit<DaemonEvent, 'payload'> {
  payloadJson: string;
}

interface SequenceBounds {
  earliestSeq: number | null;
  latestSeq: number;
}

type SqliteConnection = InstanceType<typeof Database>;

// The repository's ambient better-sqlite3 declaration omits transaction().
type TransactionConnection = SqliteConnection & {
  transaction<Args extends unknown[], Result>(
    body: (...args: Args) => Result
  ): (...args: Args) => Result;
};

function requireNonNegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(name + ' must be a non-negative safe integer');
  }
}

function serializePayload(payload: unknown): string {
  // Telegram bot credentials can also appear in message text and Bot API URLs.
  return (
    JSON.stringify(redactSecretsDeep(payload), (_key, value: unknown) =>
      typeof value === 'string' ? value.replace(/\d{5,}:[A-Za-z0-9_-]{30,}/g, '[REDACTED]') : value
    ) ?? 'null'
  );
}

export class DaemonEventLog {
  private readonly append;
  private readonly readPage;
  private readonly clearUnread;
  private readonly deleteOldEvents;

  constructor(db: SqliteConnection) {
    initializeDaemonSyncSchema(db);
    const connection = db as TransactionConnection;
    const insert = db.prepare(`
      INSERT INTO daemon_events (ts, kind, session_id, origin_channel, external_thread_id, payload_json)
      VALUES (@ts, @kind, @sessionId, @originChannel, @externalThreadId, @payloadJson)
      RETURNING seq
    `);
    const upsert = db.prepare(`
      INSERT INTO daemon_session_sync (
        session_id, origin_channel, external_thread_id, bot_id,
        unread_desktop_count, last_event_seq, updated_at
      )
      VALUES (@sessionId, @originChannel, @externalThreadId, @botId, @unread, @seq, @ts)
      ON CONFLICT(session_id) DO UPDATE SET
        external_thread_id = COALESCE(excluded.external_thread_id, daemon_session_sync.external_thread_id),
        bot_id = COALESCE(excluded.bot_id, daemon_session_sync.bot_id),
        unread_desktop_count = daemon_session_sync.unread_desktop_count + excluded.unread_desktop_count,
        last_event_seq = excluded.last_event_seq,
        updated_at = excluded.updated_at
    `);
    this.append = connection.transaction((event: AppendDaemonEvent, payloadJson: string) => {
      const { kind, sessionId, originChannel, externalThreadId = null, botId = null } = event;
      const ts = Date.now();
      const fields = { kind, sessionId, originChannel, externalThreadId, ts };
      const { seq } = insert.get({ ...fields, payloadJson }) as { seq: number };
      const unread = originChannel !== 'desktop' && kind === 'message.appended' ? 1 : 0;
      upsert.run({ ...fields, botId, unread, seq });
      return { seq, ts };
    });

    const bounds = db.prepare(`
      SELECT
        (SELECT MIN(seq) FROM daemon_events) AS earliestSeq,
        COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'daemon_events'), 0) AS latestSeq
    `);
    const page = db.prepare(`
      SELECT seq, ts, kind, session_id AS sessionId, origin_channel AS originChannel,
        external_thread_id AS externalThreadId, payload_json AS payloadJson
      FROM daemon_events
      WHERE seq > ?
      ORDER BY seq
      LIMIT ?
    `);
    const unreadCounts = db.prepare(`
      SELECT session_id AS sessionId, unread_desktop_count AS unread
      FROM daemon_session_sync
    `);
    this.readPage = connection.transaction((sinceSeq: number, limit: number): DaemonCatchUp => {
      const { earliestSeq, latestSeq } = bounds.get() as SequenceBounds;
      const truncated =
        earliestSeq === null ? sinceSeq < latestSeq : earliestSeq > 1 && sinceSeq < earliestSeq;
      const rows = page.all(sinceSeq, limit) as EventRow[];
      const counts = unreadCounts.all() as { sessionId: string; unread: number }[];
      return {
        events: rows.map(({ payloadJson, ...event }) => ({
          ...event,
          payload: JSON.parse(payloadJson),
        })),
        latestSeq,
        truncated,
        unreadBySession: Object.fromEntries(
          counts.map(({ sessionId, unread }) => [sessionId, unread])
        ),
      };
    });

    this.clearUnread = db.prepare(`
      UPDATE daemon_session_sync
      SET unread_desktop_count = 0, updated_at = ?
      WHERE session_id = ? AND unread_desktop_count <> 0
    `);
    this.deleteOldEvents = db.prepare(`
      DELETE FROM daemon_events
      WHERE seq <= (SELECT seq FROM daemon_events ORDER BY seq DESC LIMIT 1 OFFSET ?)
    `);
  }

  appendEvent(event: AppendDaemonEvent): DaemonEventReceipt {
    return this.append(event, serializePayload(event.payload));
  }

  catchUp({ sinceSeq, limit = 200 }: { sinceSeq: number; limit?: number }): DaemonCatchUp {
    requireNonNegativeInteger(sinceSeq, 'sinceSeq');
    requireNonNegativeInteger(limit, 'limit');
    return this.readPage(sinceSeq, limit);
  }

  markSessionRead(sessionId: string): void {
    this.clearUnread.run(Date.now(), sessionId);
  }

  pruneOldEvents(maxRetained = 10_000): void {
    requireNonNegativeInteger(maxRetained, 'maxRetained');
    this.deleteOldEvents.run(maxRetained);
  }
}
