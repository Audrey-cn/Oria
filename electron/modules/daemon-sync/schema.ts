import type Database from 'better-sqlite3';

export const DAEMON_EVENT_KINDS = [
  'session.created',
  'session.updated',
  'message.appended',
  'turn.started',
  'turn.completed',
  'turn.interrupted',
  'approval.requested',
  'approval.resolved',
  'artifact.created',
  'cron.completed',
] as const;

export const DAEMON_ORIGIN_CHANNELS = [
  'desktop',
  'feishu',
  'telegram',
  'wechat',
  'dingtalk',
  'cron',
  'cli',
] as const;

export type DaemonEventKind = (typeof DAEMON_EVENT_KINDS)[number];
export type DaemonOriginChannel = (typeof DAEMON_ORIGIN_CHANNELS)[number];

const eventKinds = DAEMON_EVENT_KINDS.map((kind) => "'" + kind + "'").join(', ');
const originChannels = DAEMON_ORIGIN_CHANNELS.map((channel) => "'" + channel + "'").join(', ');

export function initializeDaemonSyncSchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS daemon_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN (${eventKinds})),
      session_id TEXT NOT NULL,
      origin_channel TEXT NOT NULL CHECK (origin_channel IN (${originChannels})),
      external_thread_id TEXT,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daemon_session_sync (
      session_id TEXT PRIMARY KEY,
      origin_channel TEXT NOT NULL CHECK (origin_channel IN (${originChannels})),
      external_thread_id TEXT,
      bot_id TEXT,
      unread_desktop_count INTEGER NOT NULL DEFAULT 0,
      last_event_seq INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    -- The INTEGER PRIMARY KEY already indexes daemon_events by seq.
    CREATE INDEX IF NOT EXISTS daemon_events_session_seq
      ON daemon_events (session_id, seq);
    CREATE INDEX IF NOT EXISTS daemon_session_sync_updated_at
      ON daemon_session_sync (updated_at);
  `);
}
