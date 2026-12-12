import { afterEach, describe, it, expect, vi } from 'vitest';
import { RuntimeEventRecorder } from './runtime-event-recorder';
import type { RuntimeEvent } from '../contracts/events';
import type { Clock } from '../ports/clock';

const clock: Clock = { nowIso: () => '2026-06-25T00:00:00.000Z' };

afterEach(() => {
  vi.useRealTimers();
});

function setup(opts?: { persistDelay?: boolean; persistThrows?: boolean }) {
  const order: string[] = [];
  const published: RuntimeEvent[] = [];
  const persisted: RuntimeEvent[] = [];
  const persist = async (value: RuntimeEvent | readonly RuntimeEvent[]) => {
    if (opts?.persistThrows) throw new Error('db down');
    if (opts?.persistDelay) await Promise.resolve();
    const events = Array.isArray(value) ? value : [value as RuntimeEvent];
    for (const event of events) {
      order.push('persist:' + event.type);
      persisted.push(event);
    }
  };
  const publish = (e: RuntimeEvent) => {
    order.push('publish:' + e.type);
    published.push(e);
  };
  return {
    order,
    published,
    persisted,
    recorder: new RuntimeEventRecorder(persist, publish, clock),
  };
}

describe('RuntimeEventRecorder', () => {
  it('persists a burst as one ordered batch before publishing it', async () => {
    const batches: RuntimeEvent[][] = [];
    const published: RuntimeEvent[] = [];
    const persist = async (value: RuntimeEvent | readonly RuntimeEvent[]) => {
      batches.push(Array.isArray(value) ? [...value] : [value as RuntimeEvent]);
    };
    const recorder = new RuntimeEventRecorder(persist, (event) => published.push(event), clock);

    recorder.emit({ type: 'assistant.delta', text: 'a' });
    recorder.emit({ type: 'assistant.delta', text: 'b' });
    recorder.emit({ type: 'assistant.delta', text: 'c' });
    await recorder.drain();

    expect(batches.map((batch) => batch.map((event) => event.seq))).toEqual([[1, 2, 3]]);
    expect(published.map((event) => event.seq)).toEqual([1, 2, 3]);
  });

  it('collects nearby live events within a short batching window', async () => {
    vi.useFakeTimers();
    const batches: RuntimeEvent[][] = [];
    const published: RuntimeEvent[] = [];
    const persist = async (value: RuntimeEvent | readonly RuntimeEvent[]) => {
      batches.push(Array.isArray(value) ? [...value] : [value as RuntimeEvent]);
    };
    const recorder = new RuntimeEventRecorder(persist, (event) => published.push(event), clock);

    recorder.emit({ type: 'assistant.delta', text: 'a' });
    await vi.advanceTimersByTimeAsync(15);
    recorder.emit({ type: 'assistant.delta', text: 'b' });

    expect(published).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);

    expect(batches).toHaveLength(1);
    expect(batches[0].map((event) => event.seq)).toEqual([1, 2]);
    expect(published.map((event) => event.seq)).toEqual([1, 2]);
  });

  it('drain waits for a batch queued while an earlier persist is in flight', async () => {
    vi.useFakeTimers();
    let releaseFirst!: () => void;
    const firstPersist = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let persistCount = 0;
    const published: RuntimeEvent[] = [];
    const recorder = new RuntimeEventRecorder(
      async () => {
        persistCount += 1;
        if (persistCount === 1) await firstPersist;
      },
      (event) => published.push(event),
      clock
    );

    recorder.emit({ type: 'assistant.delta', text: 'a' });
    const draining = recorder.drain();
    await Promise.resolve();
    recorder.emit({ type: 'assistant.delta', text: 'b' });
    await vi.advanceTimersByTimeAsync(16);
    releaseFirst();
    await draining;

    expect(persistCount).toBe(2);
    expect(published.map((event) => event.seq)).toEqual([1, 2]);
  });

  it('persists before it publishes each event', async () => {
    const { order, recorder } = setup({ persistDelay: true });
    recorder.emit({ type: 'turn.start', turnId: 't1' });
    await recorder.drain();
    expect(order).toEqual(['persist:turn.start', 'publish:turn.start']);
  });

  it('stamps a monotonic seq and timestamp', async () => {
    const { published, recorder } = setup();
    recorder.emit({ type: 'assistant.delta', text: 'a' });
    recorder.emit({ type: 'assistant.delta', text: 'b' });
    await recorder.drain();
    expect(published.map((e) => e.seq)).toEqual([1, 2]);
    expect(published[0].at).toBe('2026-06-25T00:00:00.000Z');
  });

  it('stamps the owning turn id onto every event with a fixed clock', async () => {
    const published: RuntimeEvent[] = [];
    const recorder = new RuntimeEventRecorder(
      async () => undefined,
      (event) => published.push(event),
      clock,
      'turn-resume-2'
    );

    recorder.emit({ type: 'assistant.delta', text: 'a' });
    await recorder.drain();

    expect(published[0]).toMatchObject({ seq: 1, turnId: 'turn-resume-2' });
  });

  it('preserves emit order across async persists', async () => {
    const { published, recorder } = setup({ persistDelay: true });
    recorder.emit({ type: 'turn.start', turnId: 't' });
    recorder.emit({ type: 'assistant.delta', text: 'x' });
    recorder.emit({ type: 'turn.completed', turnId: 't', text: 'x', stopReason: 'stop' });
    await recorder.drain();
    expect(published.map((e) => e.type)).toEqual([
      'turn.start',
      'assistant.delta',
      'turn.completed',
    ]);
    expect(published.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('still publishes when persistence fails (availability over a lost log line)', async () => {
    const { published, persisted, recorder } = setup({ persistThrows: true });
    recorder.emit({ type: 'error', message: 'boom' });
    await recorder.drain();
    expect(persisted).toHaveLength(0);
    expect(published.map((e) => e.type)).toEqual(['error']);
  });

  it('does not mutate the caller event object', async () => {
    const { recorder } = setup();
    const original: RuntimeEvent = { type: 'assistant.delta', text: 'a' };
    recorder.emit(original);
    await recorder.drain();
    expect('seq' in original).toBe(false);
  });

  it('redacts sensitive tool, reasoning, and error fields before persist and live publish', async () => {
    const { recorder, persisted, published } = setup();
    const secret = 'sk-ant-AbCdEf0123456789ZyXwVuTs';

    recorder.emit({
      type: 'tool_call.started',
      toolCallId: 'call-1',
      toolName: 'request',
      input: { authorization: `Bearer ${secret}`, nested: { apiKey: secret } },
    });
    recorder.emit({
      type: 'tool_call.finished',
      toolCallId: 'call-1',
      toolName: 'request',
      output: `response token=${secret}`,
      metadata: {
        risk: { risk: 'dangerous', category: 'write', reason: `credential token=${secret}` },
        approval: { approved: true, reason: 'user' },
        auditSecret: secret,
      },
    });
    recorder.emit({ type: 'assistant.reasoning.delta', text: `checking ${secret}` });
    recorder.emit({ type: 'error', message: `failed with ${secret}` });
    await recorder.drain();

    expect(published).toEqual(persisted);
    expect(JSON.stringify(persisted)).not.toContain(secret);
    expect(JSON.stringify(persisted)).toContain('[REDACTED]');
    expect(persisted).toContainEqual(
      expect.objectContaining({
        type: 'tool_call.finished',
        metadata: expect.objectContaining({
          risk: expect.objectContaining({ risk: 'dangerous', category: 'write' }),
          approval: { approved: true, reason: 'user' },
        }),
      })
    );
  });
});
