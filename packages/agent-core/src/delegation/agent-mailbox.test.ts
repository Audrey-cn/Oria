import { describe, it, expect } from 'vitest';
import { AgentMailboxBus } from './agent-mailbox';

describe('AgentMailboxBus', () => {
  it('delivers messages with high-priority preemption and drains cleanly', () => {
    const bus = new AgentMailboxBus();
    bus.send({ from: 'parent', to: 'worker-1', content: 'normal-1' });
    bus.send({ from: 'parent', to: 'worker-1', content: 'normal-2' });
    bus.send({ from: 'parent', to: 'worker-1', content: 'urgent-1', priority: 'high' });

    expect(bus.pendingCount('worker-1')).toBe(3);
    const drained = bus.drain('worker-1');
    expect(drained.map((m) => m.content)).toEqual(['urgent-1', 'normal-1', 'normal-2']);
    expect(bus.pendingCount('worker-1')).toBe(0);
  });

  it('wakes sleeping waitForMessage callers reactively without polling', async () => {
    const bus = new AgentMailboxBus();
    const wakeEvents: string[] = [];
    bus.subscribe('parent', (msg) => wakeEvents.push(`${msg.from}:${msg.content}`));

    const waitPromise = bus.waitForMessage('parent', { timeoutMs: 2000 });
    const sent = bus.send({ from: 'sub-1', to: 'parent', content: 'done: 42 findings' });
    expect(sent.delivered).toBe(true);

    const received = await waitPromise;
    expect(received?.content).toBe('done: 42 findings');
    expect(wakeEvents).toEqual(['sub-1:done: 42 findings']);
  });

  it('enforces queue backpressure and rejects messages to closed mailboxes', async () => {
    const bus = new AgentMailboxBus({ maxQueueSize: 2 });
    expect(bus.send({ from: 'a', to: 'b', content: '1' }).delivered).toBe(true);
    expect(bus.send({ from: 'a', to: 'b', content: '2' }).delivered).toBe(true);
    expect(bus.send({ from: 'a', to: 'b', content: '3' })).toEqual({
      delivered: false,
      reason: 'queue_full',
    });

    const waitClosed = bus.waitForMessage('c', { timeoutMs: 2000 });
    bus.close('c');
    expect(await waitClosed).toBeUndefined();
    expect(bus.send({ from: 'a', to: 'c', content: 'late' })).toEqual({
      delivered: false,
      reason: 'recipient_closed',
    });
  });
});
