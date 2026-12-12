import { describe, expect, it } from 'vitest';
import {
  ApprovalQueue,
  type ApprovalQueueEntry,
} from '@electron/modules/execution-policy/approval-queue';

function entry(
  toolCallId: string,
  overrides: Partial<ApprovalQueueEntry> = {}
): ApprovalQueueEntry {
  return {
    requestId: `request-${toolCallId}`,
    sessionId: 'root-session',
    runId: 'root-run',
    toolCallId,
    toolName: 'shell.run',
    input: { command: `echo ${toolCallId}` },
    action: 'execute',
    cwd: '/workspace',
    targets: [
      { kind: 'command', value: `echo ${toolCallId}`, normalizedValue: `echo ${toolCallId}` },
    ],
    ruleId: 'mode.strict',
    risk: 'dangerous',
    reason: 'Strict mode requires approval.',
    decisionSource: 'mode',
    ...overrides,
  };
}

describe('ApprovalQueue', () => {
  it('keeps concurrent child requests in FIFO order under the owning root session and run', () => {
    const queue = new ApprovalQueue();

    queue.enqueue(entry('child-a'));
    queue.enqueue(entry('child-b'));
    queue.enqueue(entry('other-root', { sessionId: 'other-session', runId: 'other-run' }));

    expect(queue.pendingFor('root-session').map((item) => item.toolCallId)).toEqual([
      'child-a',
      'child-b',
    ]);
    expect(queue.pendingFor('root-session').map((item) => item.runId)).toEqual([
      'root-run',
      'root-run',
    ]);
  });

  it('resolves a tool call exactly once and retains the first terminal outcome', () => {
    const queue = new ApprovalQueue();
    queue.enqueue(entry('a'));

    expect(queue.resolve('a', { action: 'deny-continue' })).toMatchObject({
      outcome: 'user-denied',
      action: 'deny-continue',
    });
    expect(queue.resolve('a', { action: 'allow-once' })).toMatchObject({
      outcome: 'already-resolved',
      previousOutcome: 'user-denied',
    });
  });

  it('distinguishes timeout and cancellation from a user denial', () => {
    const queue = new ApprovalQueue();
    queue.enqueue(entry('timeout'));
    queue.enqueue(entry('cancel'));

    expect(queue.timeout('timeout').outcome).toBe('timed-out');
    expect(queue.cancel('cancel').outcome).toBe('cancelled');
    expect(queue.pendingFor('root-session')).toEqual([]);
  });

  it('rejects duplicate pending tool-call identities without changing FIFO order', () => {
    const queue = new ApprovalQueue();

    expect(queue.enqueue(entry('same')).outcome).toBe('enqueued');
    expect(queue.enqueue(entry('same', { runId: 'forged-child-run' })).outcome).toBe('duplicate');
    expect(queue.pendingFor('root-session')).toEqual([entry('same')]);
  });

  it('enforces FIFO for one owner while allowing an independent run lane', () => {
    const queue = new ApprovalQueue();
    queue.enqueue(entry('first'));
    queue.enqueue(entry('second'));
    queue.enqueue(entry('other-run', { runId: 'root-run-2' }));

    expect(queue.resolve('second', { action: 'allow-once' })).toMatchObject({
      outcome: 'not-head',
    });
    expect(queue.resolve('other-run', { action: 'deny-continue' })).toMatchObject({
      outcome: 'user-denied',
    });
    expect(queue.resolve('first', { action: 'deny-continue' })).toMatchObject({
      outcome: 'user-denied',
    });
    expect(queue.resolve('second', { action: 'allow-once' })).toMatchObject({
      outcome: 'user-approved',
    });
  });

  it('leases a head resolution so timeout or cancellation cannot terminalize its side effects', () => {
    const queue = new ApprovalQueue();
    queue.enqueue(entry('leased'));

    expect(queue.beginResolution('leased')).toMatchObject({ outcome: 'claimed' });
    expect(queue.timeout('leased')).toMatchObject({ outcome: 'resolution-in-progress' });
    expect(queue.cancel('leased')).toMatchObject({ outcome: 'resolution-in-progress' });
    expect(queue.releaseResolution('leased')).toMatchObject({ outcome: 'timed-out' });
    expect(queue.cancel('leased')).toMatchObject({
      outcome: 'already-resolved',
      previousOutcome: 'timed-out',
    });
  });
});
