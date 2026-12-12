import { describe, expect, it } from 'vitest';

import {
  approvalSessionsToRefresh,
  approvalStatusForChoice,
  OriaCoreApprovalSnapshotAuthority,
} from '../../src/modules/oria-shell/hooks/useOriaCoreChat';

describe('OriaCoreApprovalSnapshotAuthority', () => {
  it('rejects a snapshot overtaken by a live approval event', () => {
    const authority = new OriaCoreApprovalSnapshotAuthority();
    const snapshot = authority.begin('session-a');

    authority.invalidate('session-a');

    expect(authority.isCurrent('session-a', snapshot)).toBe(false);
  });

  it('keeps snapshot generations independent by session', () => {
    const authority = new OriaCoreApprovalSnapshotAuthority();
    const foreground = authority.begin('foreground');
    const background = authority.begin('background');

    authority.invalidate('background');

    expect(authority.isCurrent('foreground', foreground)).toBe(true);
    expect(authority.isCurrent('background', background)).toBe(false);
  });

  it('refreshes foreground and pending background sessions without selecting either', () => {
    expect(
      approvalSessionsToRefresh('foreground', new Set(['background-event']), {
        'background-state': {
          pending: {
            approvalId: 'pending',
            sessionId: 'background-state',
            command: 'redacted',
            description: 'redacted',
            choices: ['once', 'deny'],
            createdAt: 1,
            expiresAt: 2,
            status: 'pending',
          },
        },
        terminal: {
          done: {
            approvalId: 'done',
            sessionId: 'terminal',
            command: 'redacted',
            description: 'redacted',
            choices: ['once', 'deny'],
            createdAt: 1,
            expiresAt: 2,
            status: 'denied',
          },
        },
      }).sort()
    ).toEqual(['background-event', 'background-state', 'foreground']);
  });

  it('maps a validated response to a local terminal status without waiting for an event', () => {
    expect(approvalStatusForChoice('once')).toBe('approved_once');
    expect(approvalStatusForChoice('session')).toBe('approved_session');
    expect(approvalStatusForChoice('always')).toBe('approved_always');
    expect(approvalStatusForChoice('deny')).toBe('denied');
  });
});
