import { describe, expect, it } from 'vitest';
import {
  TerminalEventBacklog,
  mergeTerminalEventStreams,
  type PendingTerminalEvent,
} from '../../src/modules/chat-shell/hooks/useTerminalSessions';

function dataEvent(
  sessionId: string,
  sequence: number,
  data = `${sequence}`
): PendingTerminalEvent {
  return {
    kind: 'data',
    event: {
      kind: 'data',
      sessionId,
      sequence,
      data,
      timestamp: `2026-07-29T00:00:${String(sequence).padStart(2, '0')}Z`,
    },
  };
}

function exitEvent(sessionId: string, sequence: number): PendingTerminalEvent {
  return {
    kind: 'exit',
    event: {
      kind: 'exit',
      sessionId,
      sequence,
      code: 1,
      signal: null,
      timestamp: `2026-07-29T00:01:${String(sequence).padStart(2, '0')}Z`,
    },
  };
}

describe('terminal sequenced event merge', () => {
  it('merges snapshot and live-flight overlap exactly once in sequence order', () => {
    const result = mergeTerminalEventStreams({
      snapshotEvents: [dataEvent('pty-a', 1), dataEvent('pty-a', 2), dataEvent('pty-a', 3)],
      liveEvents: [dataEvent('pty-a', 3), dataEvent('pty-a', 4), exitEvent('pty-a', 5)],
      watermark: 0,
      snapshotLatestSequence: 3,
    });

    expect(result.events.map((item) => item.event.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(result.latestSequence).toBe(5);
  });

  it('is idempotent at an existing watermark and stably sorts out-of-order input', () => {
    const sorted = mergeTerminalEventStreams({
      snapshotEvents: [dataEvent('pty-a', 3), dataEvent('pty-a', 1)],
      liveEvents: [dataEvent('pty-a', 2), dataEvent('pty-a', 3)],
      watermark: 0,
      snapshotLatestSequence: 3,
    });
    expect(sorted.events.map((item) => item.event.sequence)).toEqual([1, 2, 3]);

    const repeated = mergeTerminalEventStreams({
      snapshotEvents: sorted.events,
      liveEvents: sorted.events,
      watermark: 5,
      snapshotLatestSequence: 5,
    });
    expect(repeated).toEqual({ events: [], latestSequence: 5 });
  });

  it('accepts a truncated snapshot that starts after a sequence gap', () => {
    const result = mergeTerminalEventStreams({
      snapshotEvents: [dataEvent('pty-a', 17), dataEvent('pty-a', 18)],
      liveEvents: [],
      watermark: 0,
      snapshotLatestSequence: 18,
    });

    expect(result.events.map((item) => item.event.sequence)).toEqual([17, 18]);
    expect(result.latestSequence).toBe(18);
  });
});

describe('TerminalEventBacklog', () => {
  it('keeps reconnect-flight events without silent eviction beyond the create limit', () => {
    const backlog = new TerminalEventBacklog({
      mode: 'reconnect-flight',
      maxEvents: 2,
      maxDataLength: 4,
    });
    for (let sequence = 1; sequence <= 70; sequence += 1) {
      backlog.push(dataEvent('pty-flight', sequence, 'data'));
    }

    expect(backlog.take('pty-flight')).toHaveLength(70);
  });

  it('keeps normal create-race buffering bounded by event and data limits', () => {
    const backlog = new TerminalEventBacklog({ maxEvents: 2, maxDataLength: 8 });
    backlog.push(dataEvent('pty-bounded', 1, 'old-'));
    backlog.push(dataEvent('pty-bounded', 2, 'mid-'));
    backlog.push(dataEvent('pty-bounded', 3, 'new'));

    expect(backlog.take('pty-bounded').map((item) => item.event.sequence)).toEqual([2, 3]);
  });

  it('takes one PTY bucket without mutating another and can clear all buckets', () => {
    const backlog = new TerminalEventBacklog();
    backlog.push(dataEvent('pty-a', 1));
    backlog.push(exitEvent('pty-b', 1));

    expect(backlog.take('pty-a')).toEqual([dataEvent('pty-a', 1)]);
    expect(backlog.take('pty-b')).toEqual([exitEvent('pty-b', 1)]);
    backlog.push(dataEvent('pty-a', 2));
    backlog.push(dataEvent('pty-b', 2));
    backlog.clear();
    expect(backlog.take('pty-a')).toEqual([]);
    expect(backlog.take('pty-b')).toEqual([]);
  });
});
