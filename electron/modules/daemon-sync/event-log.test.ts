// @vitest-environment node
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DaemonEventLog, type AppendDaemonEvent } from './index';

describe('DaemonEventLog', () => {
  let db: InstanceType<typeof Database>;
  let log: DaemonEventLog;

  beforeEach(() => {
    db = new Database(':memory:');
    log = new DaemonEventLog(db);
  });

  afterEach(() => db.close());

  function appendMessage(text: string) {
    return log.appendEvent({
      kind: 'message.appended',
      sessionId: 'feishu-session',
      originChannel: 'feishu',
      payload: { text },
    });
  }

  it('recovers all 50 offline IM messages in sequence with per-session unread counts', () => {
    const messages = Array.from({ length: 50 }, (_, index): AppendDaemonEvent => {
      const originChannel = index % 5 < 3 ? 'feishu' : 'telegram';
      return {
        kind: 'message.appended',
        sessionId: originChannel + '-session',
        originChannel,
        externalThreadId: originChannel + '-thread',
        payload: { text: 'offline message ' + index },
      };
    });
    const receipts = messages.map((message) => log.appendEvent(message));

    const desktopLog = new DaemonEventLog(db);
    const result = desktopLog.catchUp({ sinceSeq: 0 });
    expect(result.events).toEqual(
      messages.map((message, index) => ({
        ...message,
        seq: index + 1,
        ts: receipts[index].ts,
      }))
    );
    expect(receipts.map(({ seq }) => seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(result.latestSeq).toBe(50);
    expect(result.truncated).toBe(false);
    expect(result.unreadBySession).toEqual({ 'feishu-session': 30, 'telegram-session': 20 });
  });

  it('clears only the selected session and counts only new non-desktop messages as unread', () => {
    appendMessage('old');
    log.appendEvent({
      kind: 'message.appended',
      sessionId: 'telegram-session',
      originChannel: 'telegram',
      payload: { text: 'other' },
    });
    log.markSessionRead('feishu-session');
    log.markSessionRead('missing-session');
    expect(log.catchUp({ sinceSeq: 2 }).unreadBySession).toEqual({
      'feishu-session': 0,
      'telegram-session': 1,
    });
    log.appendEvent({
      kind: 'message.appended',
      sessionId: 'feishu-session',
      originChannel: 'desktop',
      payload: { text: 'desktop reply' },
    });
    log.appendEvent({
      kind: 'turn.completed',
      sessionId: 'feishu-session',
      originChannel: 'feishu',
      payload: {},
    });
    appendMessage('new');
    expect(log.catchUp({ sinceSeq: 5 }).unreadBySession).toEqual({
      'feishu-session': 1,
      'telegram-session': 1,
    });
  });

  it('returns a bounded ascending page and the high-water sequence independently', () => {
    for (let index = 0; index < 202; index++) appendMessage(String(index));

    const first = log.catchUp({ sinceSeq: 0 });
    expect(first.events).toHaveLength(200);
    expect(first.events.at(-1)?.seq).toBe(200);
    expect(first.latestSeq).toBe(202);
    expect(first.truncated).toBe(false);
    const next = log.catchUp({ sinceSeq: 200, limit: 1 });
    expect(next.events.map(({ seq }) => seq)).toEqual([201]);
    expect(next.latestSeq).toBe(202);
  });

  it('flags a cursor behind retention and preserves unread counts and sequence allocation', () => {
    for (let index = 0; index < 6; index++) appendMessage(String(index));
    log.pruneOldEvents(2);

    const stale = log.catchUp({ sinceSeq: 1 });
    expect(stale.events.map(({ seq }) => seq)).toEqual([5, 6]);
    expect(stale.latestSeq).toBe(6);
    expect(stale.truncated).toBe(true);
    expect(stale.unreadBySession).toEqual({ 'feishu-session': 6 });
    expect(log.catchUp({ sinceSeq: 5 }).truncated).toBe(false);
    expect(log.catchUp({ sinceSeq: 4 }).truncated).toBe(true);

    log.pruneOldEvents(0);
    expect(log.catchUp({ sinceSeq: 5 })).toEqual({
      events: [],
      latestSeq: 6,
      truncated: true,
      unreadBySession: { 'feishu-session': 6 },
    });
    expect(log.catchUp({ sinceSeq: 6 }).truncated).toBe(false);
    expect(appendMessage('after pruning').seq).toBe(7);
  });

  it('redacts nested credentials and recognizable tokens before writing the payload', () => {
    const token = 'invented-credential-for-test';
    const telegramToken = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi';
    log.appendEvent({
      kind: 'message.appended',
      sessionId: 'telegram-session',
      originChannel: 'telegram',
      payload: {
        nested: [{ botToken: token }],
        text: 'call https://api.telegram.org/bot' + telegramToken + '/getMe',
      },
    });

    const stored = db.prepare('SELECT payload_json FROM daemon_events').get() as {
      payload_json: string;
    };
    expect(stored.payload_json).not.toContain(token);
    expect(stored.payload_json).not.toContain(telegramToken);
    expect(log.catchUp({ sinceSeq: 0 }).events[0]?.payload).toEqual({
      nested: [{ botToken: '[REDACTED]' }],
      text: 'call https://api.telegram.org/bot[REDACTED]/getMe',
    });
  });

  it('rolls back the event when the sync update fails', () => {
    db.exec(`
      CREATE TRIGGER reject_sync_insert BEFORE INSERT ON daemon_session_sync
      BEGIN
        SELECT RAISE(ABORT, 'sync write rejected');
      END;
    `);
    expect(() => appendMessage('failed')).toThrow('sync write rejected');
    expect(log.catchUp({ sinceSeq: 0 })).toEqual({
      events: [],
      latestSeq: 0,
      truncated: false,
      unreadBySession: {},
    });
  });

  it('preserves the session origin and routing metadata on a Desktop reply', () => {
    log.appendEvent({
      kind: 'session.created',
      sessionId: 'feishu-session',
      originChannel: 'feishu',
      externalThreadId: 'feishu-thread',
      botId: 'feishu-bot',
      payload: {},
    });
    const reply = log.appendEvent({
      kind: 'message.appended',
      sessionId: 'feishu-session',
      originChannel: 'desktop',
      payload: { text: 'reply' },
    });
    expect(db.prepare('SELECT * FROM daemon_session_sync').get()).toEqual({
      session_id: 'feishu-session',
      origin_channel: 'feishu',
      external_thread_id: 'feishu-thread',
      bot_id: 'feishu-bot',
      unread_desktop_count: 0,
      last_event_seq: reply.seq,
      updated_at: reply.ts,
    });
  });
});
