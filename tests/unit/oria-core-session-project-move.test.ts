import { describe, expect, it, vi } from 'vitest';

import { reassignOriaCoreSessionWorkspace } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';

const input = {
  sessionId: 'session-1',
  target: {
    workspaceKind: 'project' as const,
    project: { id: 'p_target', path: '/project', profile: 'work', isAuto: false },
  },
};

describe('reassignOriaCoreSessionWorkspace', () => {
  it('refreshes authoritative sessions only after the move succeeds', async () => {
    const order: string[] = [];
    const reassign = vi.fn(async () => {
      order.push('reassign');
    });
    const refresh = vi.fn(async () => {
      order.push('refresh');
      return { status: 'committed' as const, sessions: [] };
    });

    await reassignOriaCoreSessionWorkspace({ reassign, refresh }, input);

    expect(order).toEqual(['reassign', 'refresh']);
    expect(reassign).toHaveBeenCalledWith(input);
  });

  it('does not refresh or project a new group when the move fails', async () => {
    const refresh = vi.fn();

    await expect(
      reassignOriaCoreSessionWorkspace(
        {
          reassign: vi.fn(async () => {
            throw new Error('session busy');
          }),
          refresh,
        },
        input
      )
    ).rejects.toThrow('session busy');

    expect(refresh).not.toHaveBeenCalled();
  });
});
