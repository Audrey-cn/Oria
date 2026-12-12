import { beforeEach, describe, expect, it, vi } from 'vitest';

const electronHarness = vi.hoisted(() => ({
  webContentsById: new Map<
    number,
    {
      isDestroyed: () => boolean;
      send: (...args: unknown[]) => void;
    }
  >(),
  windowsByWebContents: new Map<
    object,
    {
      isDestroyed: () => boolean;
      webContents: { isDestroyed: () => boolean; send: (...args: unknown[]) => void };
    }
  >(),
}));

vi.mock('electron', () => ({
  webContents: {
    fromId: (id: number) => electronHarness.webContentsById.get(id) ?? null,
  },
  BrowserWindow: {
    fromWebContents: (contents: object) =>
      electronHarness.windowsByWebContents.get(contents) ?? null,
  },
}));

import { createWindowRegistryService } from '../../electron/modules/window-registry/service';

function attachLiveWindow(webContentsId: number, send = vi.fn()) {
  const contents = {
    isDestroyed: () => false,
    send,
  };
  electronHarness.webContentsById.set(webContentsId, contents);
  electronHarness.windowsByWebContents.set(contents, {
    isDestroyed: () => false,
    webContents: contents,
  });
  return { contents, send };
}

describe('WindowRegistry multi-window ownership', () => {
  beforeEach(() => {
    electronHarness.webContentsById.clear();
    electronHarness.windowsByWebContents.clear();
  });

  it('keeps the replacement owner when a stale registration is disposed', () => {
    const registry = createWindowRegistryService();
    const first = registry.register('thread:session-a', 11, 'thread', 'session-a');
    const replacement = registry.register('thread:session-a', 12, 'thread', 'session-a');

    expect(first).toEqual(
      expect.objectContaining({ generation: expect.any(Number), dispose: expect.any(Function) })
    );
    expect(replacement).toEqual(
      expect.objectContaining({ generation: expect.any(Number), dispose: expect.any(Function) })
    );
    expect(first.dispose()).toBe(false);
    expect(registry.getById('thread:session-a')?.webContentsId).toBe(12);
    expect(replacement.dispose()).toBe(true);
    expect(registry.getById('thread:session-a')).toBeUndefined();
  });

  it('looks up owners by webContents and enforces role-scoped session access', () => {
    const registry = createWindowRegistryService();
    registry.register('main', 1, 'main');
    registry.register('thread:session-a', 2, 'thread', 'session-a');
    registry.register('quick', 3, 'quick', 'quick');

    const ownershipApi = registry as unknown as {
      getByWebContentsId?: (webContentsId: number) => unknown;
      isSessionAuthorized?: (webContentsId: number, sessionId: string) => boolean;
    };
    expect(ownershipApi.getByWebContentsId).toBeTypeOf('function');
    expect(ownershipApi.isSessionAuthorized).toBeTypeOf('function');
    if (!ownershipApi.getByWebContentsId || !ownershipApi.isSessionAuthorized) return;

    expect(ownershipApi.getByWebContentsId.call(registry, 2)).toEqual(
      expect.objectContaining({ id: 'thread:session-a', sessionId: 'session-a', type: 'thread' })
    );
    expect(ownershipApi.isSessionAuthorized.call(registry, 1, 'session-any')).toBe(true);
    expect(ownershipApi.isSessionAuthorized.call(registry, 2, 'session-a')).toBe(true);
    expect(ownershipApi.isSessionAuthorized.call(registry, 2, 'session-b')).toBe(false);
    expect(ownershipApi.isSessionAuthorized.call(registry, 3, 'quick')).toBe(true);
    expect(ownershipApi.isSessionAuthorized.call(registry, 3, 'session-a')).toBe(false);
    expect(ownershipApi.isSessionAuthorized.call(registry, 999, 'session-a')).toBe(false);
  });

  it('continues session delivery after one window throws and reports the outcome', () => {
    const registry = createWindowRegistryService();
    const failed = attachLiveWindow(
      21,
      vi.fn(() => {
        throw new Error('renderer closing');
      })
    );
    const healthy = attachLiveWindow(22);
    registry.register('thread:a', 21, 'thread', 'shared-session');
    registry.register('thread:b', 22, 'thread', 'shared-session');

    const result = registry.sendToSession('shared-session', 'agent:run-event', { order: 1 });

    expect(result).toEqual({ attempted: 2, delivered: 1, failed: 1 });
    expect(failed.send).toHaveBeenCalledOnce();
    expect(healthy.send).toHaveBeenCalledWith('agent:run-event', { order: 1 });
  });

  it('delivers an owned session event to the main presentation window and exact thread only', () => {
    const registry = createWindowRegistryService();
    const main = attachLiveWindow(23);
    const owner = attachLiveWindow(24);
    const other = attachLiveWindow(25);
    registry.register('main', 23, 'main');
    registry.register('thread:session-a', 24, 'thread', 'session-a');
    registry.register('thread:session-b', 25, 'thread', 'session-b');

    const result = registry.sendToSession('session-a', 'tool:request-approval', {
      toolCallId: 'call-a',
    });

    expect(result).toEqual({ attempted: 2, delivered: 2, failed: 0 });
    expect(main.send).toHaveBeenCalledWith('tool:request-approval', { toolCallId: 'call-a' });
    expect(owner.send).toHaveBeenCalledWith('tool:request-approval', { toolCallId: 'call-a' });
    expect(other.send).not.toHaveBeenCalled();
  });

  it('continues broadcast delivery after one window throws and reports the outcome', () => {
    const registry = createWindowRegistryService();
    attachLiveWindow(
      31,
      vi.fn(() => {
        throw new Error('renderer closing');
      })
    );
    const healthy = attachLiveWindow(32);
    registry.register('thread:a', 31, 'thread', 'session-a');
    registry.register('thread:b', 32, 'thread', 'session-b');

    const result = registry.broadcast('mcp:connections-changed', { revision: 4 });

    expect(result).toEqual({ attempted: 2, delivered: 1, failed: 1 });
    expect(healthy.send).toHaveBeenCalledWith('mcp:connections-changed', { revision: 4 });
  });
});
