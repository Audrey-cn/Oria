import { describe, expect, it } from 'vitest';

import {
  applyApprovalResolution,
  interruptPendingApprovals,
  mergeApprovalRequest,
  reconcileApprovalSnapshot,
  removeApprovalSession,
} from '../../src/modules/oria-shell/model/oriaCoreApprovalState';
import type {
  OriaCoreApprovalCollection,
  OriaCoreApprovalView,
} from '../../src/modules/oria-shell/model/types';

function approval(
  approvalId: string,
  sessionId: string,
  override: Partial<OriaCoreApprovalView> = {}
): OriaCoreApprovalView {
  return {
    approvalId,
    sessionId,
    command: 'redacted command',
    description: 'dangerous operation',
    choices: ['once', 'deny'],
    createdAt: 1,
    expiresAt: 2,
    status: 'pending',
    ...override,
  };
}

describe('Hermes approval state', () => {
  it('keeps approvals isolated by session and terminal state monotonic', () => {
    let state: OriaCoreApprovalCollection = {};
    state = mergeApprovalRequest(state, approval('a', 's1'));
    state = mergeApprovalRequest(state, approval('b', 's1'));
    state = mergeApprovalRequest(state, approval('c', 's2'));
    state = applyApprovalResolution(state, {
      approvalId: 'a',
      sessionId: 's1',
      status: 'approved_once',
      choice: 'once',
    });
    state = mergeApprovalRequest(state, approval('a', 's1'));

    expect(state.s1?.a?.status).toBe('approved_once');
    expect(state.s1?.b?.status).toBe('pending');
    expect(state.s2?.c?.status).toBe('pending');
  });

  it('does not let a response fallback overwrite an earlier terminal event', () => {
    const terminal = approval('a', 's1', { status: 'timed_out' });
    const state = { s1: { a: terminal } };

    expect(
      applyApprovalResolution(state, {
        approvalId: 'a',
        sessionId: 's1',
        status: 'approved_once',
        choice: 'once',
      })
    ).toBe(state);
  });

  it('lets an authoritative Hermes terminal event replace local stale state', () => {
    const stale = approval('a', 's1', { status: 'stale', error: 'expired locally' });
    const state = { s1: { a: stale } };
    const next = applyApprovalResolution(state, {
      approvalId: 'a',
      sessionId: 's1',
      status: 'approved_once',
      choice: 'once',
    });

    expect(next.s1?.a).toMatchObject({
      status: 'approved_once',
      choice: 'once',
      error: undefined,
    });
  });

  it('reconciles a pending snapshot without deleting terminal evidence', () => {
    const terminal = approval('done', 's1', { status: 'denied' });
    const initial = {
      s1: {
        done: terminal,
        stale: approval('stale', 's1'),
        keep: approval('keep', 's1'),
      },
    };

    const next = reconcileApprovalSnapshot(initial, 's1', [
      approval('keep', 's1', { description: 'authoritative' }),
      approval('new', 's1'),
    ]);

    expect(next.s1?.done).toBe(terminal);
    expect(next.s1?.stale?.status).toBe('stale');
    expect(next.s1?.keep?.description).toBe('authoritative');
    expect(next.s1?.new?.status).toBe('pending');
  });

  it('preserves collection identity when an event is an exact no-op', () => {
    const request = approval('a', 's1');
    const state = mergeApprovalRequest({}, request);
    expect(mergeApprovalRequest(state, request)).toBe(state);
  });

  it('keeps stale state terminal and interrupts only pending approvals', () => {
    let state: OriaCoreApprovalCollection = {
      s1: {
        stale: approval('stale', 's1', { status: 'stale', error: 'expired' }),
        pending: approval('pending', 's1'),
      },
      s2: { pending: approval('pending', 's2') },
    };
    state = mergeApprovalRequest(state, approval('stale', 's1'));
    expect(state.s1?.stale?.status).toBe('stale');
    expect(state.s1?.stale?.error).toBe('expired');

    state = interruptPendingApprovals(state, 's1');
    expect(state.s1?.pending?.status).toBe('interrupted');
    expect(state.s2?.pending?.status).toBe('pending');
  });

  it('removes all local approval evidence for a released session only', () => {
    const state = {
      s1: { pending: approval('pending', 's1') },
      s2: { keep: approval('keep', 's2') },
    };
    const next = removeApprovalSession(state, 's1');

    expect(next.s1).toBeUndefined();
    expect(next.s2).toBe(state.s2);
    expect(removeApprovalSession(next, 'missing')).toBe(next);
  });
});
