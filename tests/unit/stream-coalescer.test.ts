import { describe, it, expect, beforeEach } from 'vitest';
import {
  StreamUpdateCoalescer,
  isCoalescableUpdate,
} from '@electron/modules/agent-bridge/stream-coalescer';
import type { AgentRunEventPayload } from '@electron/modules/agent-bridge/types';

function ev(partial: Partial<AgentRunEventPayload>): AgentRunEventPayload {
  return {
    eventType: 'run:step:update',
    runId: 'r1',
    stepId: 's1',
    order: 0,
    kind: 'model',
    title: 'Receiving response',
    status: 'running',
    ...partial,
  } as AgentRunEventPayload;
}

function streamingUpdate(itemId: string, content: string): AgentRunEventPayload {
  return ev({
    eventType: 'run:step:update',
    turnItem: { itemId, type: 'assistant-message', phase: 'delta', status: 'running', content },
  });
}

function streamingDelta(itemId: string, contentDelta: string): AgentRunEventPayload {
  return ev({
    eventType: 'run:step:update',
    turnItem: {
      itemId,
      type: 'assistant-message',
      phase: 'delta',
      status: 'running',
      contentDelta,
    },
  });
}

function streamingOutputDelta(itemId: string, outputDelta: string): AgentRunEventPayload {
  return ev({
    eventType: 'run:step:update',
    turnItem: {
      itemId,
      type: 'tool',
      phase: 'update',
      status: 'running',
      outputDelta,
    },
  });
}

// Manual timer: capture scheduled callbacks so the test controls "frame" flushes.
let timers: Array<() => void>;
let emitted: Array<{ sessionId: string; event: AgentRunEventPayload }>;
let coalescer: StreamUpdateCoalescer;

beforeEach(() => {
  timers = [];
  emitted = [];
  coalescer = new StreamUpdateCoalescer({
    emit: (sessionId, event) => emitted.push({ sessionId, event }),
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length - 1;
    },
    clearTimer: () => {},
  });
});

function fireTimer(): void {
  const pending = timers.shift();
  pending?.();
}

describe('isCoalescableUpdate', () => {
  it('only coalesces streaming run:step:update events', () => {
    expect(isCoalescableUpdate(streamingUpdate('a', 'x'))).toBe(true);
    expect(isCoalescableUpdate(ev({ eventType: 'run:step:complete' }))).toBe(false);
    expect(isCoalescableUpdate(ev({ eventType: 'run:step:update', turnItem: undefined }))).toBe(
      false
    );
    expect(
      isCoalescableUpdate(
        ev({
          eventType: 'run:step:update',
          turnItem: { itemId: 'a', type: 'reasoning', status: 'complete' },
        })
      )
    ).toBe(false);
  });
});

describe('StreamUpdateCoalescer', () => {
  it('buffers streaming updates and emits only the latest per item on flush', () => {
    coalescer.push('sess', streamingUpdate('msg', 'a'));
    coalescer.push('sess', streamingUpdate('msg', 'ab'));
    coalescer.push('sess', streamingUpdate('msg', 'abc'));
    expect(emitted).toHaveLength(0); // nothing emitted yet — buffered for the frame

    fireTimer();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].event.turnItem?.content).toBe('abc'); // latest wins
  });

  it('preserves every incremental content delta coalesced within one frame', () => {
    coalescer.push('sess', streamingDelta('msg', 'a'));
    coalescer.push('sess', streamingDelta('msg', 'b'));
    coalescer.push('sess', streamingDelta('msg', 'c'));

    fireTimer();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].event.turnItem?.contentDelta).toBe('abc');
  });

  it('does not concatenate the same stable native delta twice', () => {
    const first = { ...streamingDelta('msg', 'a'), id: 'runtime:r1:turn-1:1' };
    const duplicate = { ...streamingDelta('msg', 'b'), id: 'runtime:r1:turn-1:2' };

    coalescer.push('sess', first);
    coalescer.push('sess', duplicate);
    coalescer.push('sess', { ...duplicate });
    fireTimer();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].event.id).toBe(duplicate.id);
    expect(emitted[0].event.turnItem?.contentDelta).toBe('ab');
  });

  it('preserves every incremental tool output delta coalesced within one frame', () => {
    coalescer.push('sess', streamingOutputDelta('tool', 'one'));
    coalescer.push('sess', streamingOutputDelta('tool', ' two'));

    fireTimer();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].event.turnItem?.outputDelta).toBe('one two');
  });

  it('preserves a pending delta when a metadata-only running update follows', () => {
    coalescer.push('sess', streamingDelta('msg', 'kept'));
    coalescer.push(
      'sess',
      ev({
        turnItem: {
          itemId: 'msg',
          type: 'assistant-message',
          phase: 'update',
          status: 'running',
          title: 'Receiving response',
        },
      })
    );

    fireTimer();

    expect(emitted[0].event.turnItem?.contentDelta).toBe('kept');
  });

  it('appends an incremental delta to a pending full content update', () => {
    coalescer.push('sess', streamingUpdate('msg', 'ab'));
    coalescer.push('sess', streamingDelta('msg', 'c'));

    fireTimer();

    expect(emitted[0].event.turnItem?.content).toBe('abc');
    expect(emitted[0].event.turnItem?.contentDelta).toBeUndefined();
  });

  it('preserves cross-item arrival order and only merges contiguous segments', () => {
    coalescer.push('sess', streamingUpdate('reasoning', 'r1'));
    coalescer.push('sess', streamingUpdate('message', 'm1'));
    coalescer.push('sess', streamingUpdate('reasoning', 'r2'));
    fireTimer();
    expect(emitted).toHaveLength(3);
    expect(emitted.map((e) => e.event.turnItem?.content)).toEqual(['r1', 'm1', 'r2']);
  });

  it('flushes pending updates before a non-coalescable event (ordering)', () => {
    coalescer.push('sess', streamingUpdate('msg', 'partial'));
    coalescer.push(
      'sess',
      ev({ eventType: 'run:step:complete', kind: 'model', status: 'complete' })
    );
    // the buffered update is flushed first, then the complete event — same tick, no timer needed
    expect(emitted).toHaveLength(2);
    expect(emitted[0].event.turnItem?.content).toBe('partial');
    expect(emitted[1].event.eventType).toBe('run:step:complete');
  });

  it('passes non-streaming events straight through', () => {
    coalescer.push('sess', ev({ eventType: 'run:start', kind: 'thinking', status: 'running' }));
    expect(emitted).toHaveLength(1);
    expect(emitted[0].event.eventType).toBe('run:start');
  });

  it('schedules only one timer for a burst', () => {
    coalescer.push('sess', streamingUpdate('msg', 'a'));
    coalescer.push('sess', streamingUpdate('msg', 'ab'));
    coalescer.push('sess', streamingUpdate('msg', 'abc'));
    expect(timers).toHaveLength(1); // single trailing flush, not one per push
  });

  it('isolates items by session', () => {
    coalescer.push('A', streamingUpdate('msg', 'a-content'));
    coalescer.push('B', streamingUpdate('msg', 'b-content'));
    fireTimer();
    expect(emitted).toHaveLength(2);
    expect(emitted.map((e) => e.sessionId).sort()).toEqual(['A', 'B']);
  });

  it('flush is a no-op when nothing is buffered', () => {
    coalescer.flush();
    expect(emitted).toHaveLength(0);
  });
});
