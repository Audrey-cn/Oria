import { describe, expect, it } from 'vitest';
import {
  beginSessionWorkspaceActivation,
  completeSessionWorkspaceActivation,
  failSessionWorkspaceActivation,
  initialSessionWorkspaceAccess,
} from '../../src/modules/chat-shell/hooks/useSessionWorkspaceAccess';

describe('session filesystem workspace access gate', () => {
  it('keeps Files gated until main confirms the persisted session root', () => {
    const activating = beginSessionWorkspaceActivation(initialSessionWorkspaceAccess, 'session-1');
    expect(activating).toEqual({
      sessionId: 'session-1',
      status: 'activating',
      ready: false,
      error: '',
    });

    expect(
      completeSessionWorkspaceActivation(activating, 'session-1', {
        ok: true,
        workspaceKind: 'project',
      })
    ).toEqual({
      sessionId: 'session-1',
      status: 'ready',
      ready: true,
      error: '',
    });
  });

  it('does not let an older activation authorize a newly selected session', () => {
    const first = beginSessionWorkspaceActivation(initialSessionWorkspaceAccess, 'session-1');
    const second = beginSessionWorkspaceActivation(first, 'session-2');

    expect(
      completeSessionWorkspaceActivation(second, 'session-1', {
        ok: true,
        workspaceKind: 'project',
      })
    ).toBe(second);
    expect(
      completeSessionWorkspaceActivation(second, 'session-2', {
        ok: true,
        workspaceKind: 'project',
      }).ready
    ).toBe(true);
  });

  it('fails closed when main rejects a missing or orphaned binding', () => {
    const activating = beginSessionWorkspaceActivation(initialSessionWorkspaceAccess, 'session-1');
    expect(
      completeSessionWorkspaceActivation(activating, 'session-1', {
        ok: false,
        error: 'Managed worktree is orphaned.',
      })
    ).toEqual({
      sessionId: 'session-1',
      status: 'error',
      ready: false,
      error: 'Managed worktree is orphaned.',
    });
    expect(
      failSessionWorkspaceActivation(activating, 'session-1', new Error('IPC failed'))
    ).toEqual({
      sessionId: 'session-1',
      status: 'error',
      ready: false,
      error: 'IPC failed',
    });
  });
});
