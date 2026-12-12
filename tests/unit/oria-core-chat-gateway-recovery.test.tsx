import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useOriaCoreShellActivity } from '../../src/modules/oria-shell/hooks/useOriaCoreShellActivity';
import { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import { setCachedSessionMessages } from '../../src/modules/oria-shell/model/sessionHistoryCache';
import { formatOriaCoreComposerError } from '../../src/shared/lib/oria-core/composer-errors';
import type {
  OriaCoreHostEventView,
  OriaCoreHistoryMessageView,
  OriaCoreRuntimeStatusView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';

const ready: OriaCoreRuntimeStatusView = {
  state: 'ready',
  version: 'test',
  commit: 'test',
  pid: 42,
};
const restarting: OriaCoreRuntimeStatusView = { ...ready, state: 'restarting' };
const disconnected = new Error(
  "Error invoking remote method 'oria-engine:list-sessions': Error: Oria Engine WebSocket closed (code 1006)"
);
const row: OriaCoreSessionView = {
  sessionId: 'thread',
  storedSessionId: 'stored-thread',
  profile: null,
  parentSessionId: null,
  title: 'Thread',
  workspaceKind: 'projectless',
  cwd: null,
  updatedAt: '2026-12-08T01:00:00.000Z',
  pinned: false,
  semanticArchive: null,
};

function install() {
  const offEvent = vi.fn();
  const offStatus = vi.fn();
  const api = {
    getStatus: vi.fn(async () => ready),
    onStatus: vi.fn((_cb: (status: OriaCoreRuntimeStatusView) => void) => offStatus),
    onEvent: vi.fn((_cb: (event: OriaCoreHostEventView) => void) => offEvent),
    listProfiles: vi.fn(async (): Promise<string[]> => []),
    listSessions: vi.fn(async ({ archived }: { archived: string; profile?: string | null }) =>
      archived === 'only' ? [] : [row]
    ),
    listProfileHandoffWorkflows: vi.fn(async () => ({
      workflows: [],
      handoffs: [],
      tombstones: [],
    })),
    reconcileProfileHandoffs: vi.fn(async () => ({})),
    activateSession: vi.fn(async (): Promise<void | { running: boolean }> => {}),
    getHistory: vi.fn(async (): Promise<OriaCoreHistoryMessageView[]> => []),
    listApprovals: vi.fn(async (): Promise<unknown[]> => []),
    submitPrompt: vi.fn(),
  };
  vi.stubGlobal('electronAPI', { oriaCore: api });
  const status = (value: OriaCoreRuntimeStatusView) => api.onStatus.mock.calls[0][0](value);
  return { api, status, offEvent, offStatus };
}

afterEach(() => {
  cleanup();
  setCachedSessionMessages('thread', []);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
  window.localStorage.clear();
});

describe('workbench gateway read recovery', () => {
  const timedOut = new Error(
    "Error invoking remote method 'oria-engine:get-history-window': Error: Oria Core JSON-RPC request session.history timed out after 30000ms"
  );
  const notOwned = new Error(
    "Error invoking remote method 'oria-engine:list-approvals': Error: Renderer 2 does not own Oria session thread"
  );
  const page = {
    messages: [{ role: 'user' as const, content: 'current', rowId: 21 }],
    previousCursor: 21,
  };

  it('bounds a missing startup reply, then discards it after the status recheck succeeds', async () => {
    vi.useFakeTimers();
    const { api } = install();
    const missing = Promise.withResolvers<OriaCoreRuntimeStatusView>();
    api.getStatus.mockReturnValueOnce(missing.promise);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => vi.advanceTimersByTimeAsync(6000).then(() => {}));
    expect(result.current.error).toBeNull();
    expect(api.getStatus).toHaveBeenCalledOnce();
    expect(api.reconcileProfileHandoffs).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1000).then(() => {}));
    expect(api.getStatus).toHaveBeenCalledTimes(2);
    expect(result.current.sessionsAreAuthoritative).toBe(true);
    await act(async () => missing.resolve(restarting));
    expect(result.current.projection.status.state).toBe('ready');
    expect(api.reconcileProfileHandoffs).toHaveBeenCalledOnce();
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('stops after two missing status replies and cancels a pending read on unmount', async () => {
    vi.useFakeTimers();
    const { api } = install();
    api.getStatus.mockImplementation(() => new Promise(() => {}));
    const { result, unmount } = renderHook(useOriaCoreChat);
    await act(async () => vi.advanceTimersByTimeAsync(30000).then(() => {}));
    expect(api.getStatus).toHaveBeenCalledTimes(2);
    expect(result.current.error).toMatch(/timed out|超时/);
    expect(api.reconcileProfileHandoffs).not.toHaveBeenCalled();
    expect(api.activateSession).not.toHaveBeenCalled();
    expect(api.submitPrompt).not.toHaveBeenCalled();
    unmount();
    const timers = vi.getTimerCount();
    const second = renderHook(useOriaCoreChat);
    expect(vi.getTimerCount()).toBeGreaterThan(timers);
    second.unmount();
    expect(vi.getTimerCount()).toBe(timers);
    await vi.advanceTimersByTimeAsync(30000);
    expect(api.getStatus).toHaveBeenCalledTimes(3);
  });

  it('drops old ownership, history, approvals and run state when a public id is rebound', async () => {
    const { api } = install();
    api.getHistory.mockResolvedValueOnce([{ role: 'user', content: 'old conversation', rowId: 3 }]);
    api.listApprovals.mockResolvedValueOnce([{ approvalId: 'old', status: 'pending' }]);
    api.activateSession.mockResolvedValueOnce({ running: true });
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      await result.current.activateSession('thread');
    });
    expect(result.current.projection.approvalsBySession.thread?.old).toBeTruthy();
    api.listSessions.mockImplementation(async ({ archived }) =>
      archived === 'only' ? [] : [{ ...row, storedSessionId: 'new-owner', running: false }]
    );
    await act(async () => result.current.reloadSessions());
    expect(result.current.projection.activeSessionId).toBeNull();
    const nextClaim = Promise.withResolvers<void>();
    api.activateSession.mockReturnValueOnce(nextClaim.promise);
    await act(async () => {
      void result.current.activateSession('thread');
    });
    expect(result.current.ownedSessionId).toBeNull();
    expect(result.current.projection.approvalsBySession.thread).toBeUndefined();
    expect(result.current.projection.messages).toEqual([]);
    expect(result.current.projection.activeTurnStatus).toBe('idle');
    await act(async () => nextClaim.resolve());
    expect(result.current.ownedSessionId).toBe('thread');
  });

  it('reopens the selected history after a bounded timeout without replaying the prompt', async () => {
    vi.useFakeTimers();
    const { api } = install();
    const read = vi
      .fn(async () => page)
      .mockRejectedValueOnce(timedOut)
      .mockRejectedValueOnce(timedOut);
    Object.assign(api, { getHistoryWindow: read, prefetchHistoryWindow: vi.fn() });
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      void result.current.activateSession('thread');
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.error).toMatch(/timed out|超时/);
    await act(async () => result.current.reloadSessions());
    expect(read).toHaveBeenCalledTimes(3);
    expect(result.current.projection.messages[0]?.content).toBe('current');
    expect(result.current.error).toBeNull();
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('does not let an obsolete reload fallback replace a newer successful catalog', async () => {
    vi.useFakeTimers();
    const { api } = install();
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    api.listSessions.mockRejectedValueOnce(disconnected);
    await act(async () => {
      void result.current.reloadSessions();
    });
    await act(async () => result.current.reloadSessions());
    await act(async () => vi.advanceTimersByTimeAsync(5000).then(() => {}));
    expect(api.listSessions).toHaveBeenCalledTimes(6);
    expect(result.current.error).toBeNull();
  });

  it('allows a manual retry to finish startup after both status reads fail', async () => {
    vi.useFakeTimers();
    const { api } = install();
    window.history.replaceState({}, '', '/?sessionId=thread');
    api.getStatus.mockRejectedValueOnce(disconnected).mockRejectedValueOnce(disconnected);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => vi.advanceTimersByTimeAsync(5000).then(() => {}));
    expect(result.current.error).toBeTruthy();
    expect(api.getStatus).toHaveBeenCalledTimes(2);
    await act(async () => result.current.reloadSessions());
    expect(result.current.projection.status.state).toBe('ready');
    expect(result.current.ownedSessionId).toBe('thread');
    expect(api.getStatus).toHaveBeenCalledTimes(3);
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('keeps a newer manual catalog when an initial status read fails late', async () => {
    const { api } = install();
    const snapshot = Promise.withResolvers<OriaCoreRuntimeStatusView>();
    api.getStatus.mockReturnValueOnce(snapshot.promise);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => result.current.reloadSessions());
    await act(async () => snapshot.reject(new Error('Obsolete startup failure')));
    expect(result.current.sessionsAreAuthoritative).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it('recovers a transient page error during a manual catalog reload without repeating handoff writes', async () => {
    vi.useFakeTimers();
    const { api } = install();
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    api.listSessions.mockRejectedValueOnce(disconnected);
    await act(async () => {
      void result.current.reloadSessions();
    });
    expect(result.current.error).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(5000).then(() => {}));
    expect(result.current.error).toBeNull();
    expect(api.listSessions).toHaveBeenCalledTimes(6);
    expect(api.reconcileProfileHandoffs).toHaveBeenCalledOnce();
  });

  it('limits failed approval reads and lets retry refresh the visible snapshot', async () => {
    vi.useFakeTimers();
    const { api } = install();
    api.listApprovals.mockRejectedValue(disconnected);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      await result.current.activateSession('thread');
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(api.listApprovals).toHaveBeenCalledTimes(2);
    expect(result.current.error).toMatch(/connection.*interrupted|连接.*中断/i);
    api.listApprovals.mockResolvedValue([]);
    await act(async () => result.current.reloadSessions());
    expect(api.listApprovals).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeNull();
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('cancels a queued page retry when a new selection takes over', async () => {
    vi.useFakeTimers();
    const { api } = install();
    const read = vi.fn(async () => page).mockRejectedValueOnce(timedOut);
    Object.assign(api, { getHistoryWindow: read, prefetchHistoryWindow: vi.fn() });
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      void result.current.activateSession('thread');
    });
    await act(async () => {
      await result.current.activateSession('other');
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(read.mock.calls).toEqual([[{ sessionId: 'thread' }], [{ sessionId: 'other' }]]);
    expect(result.current.projection.activeSessionId).toBe('other');
    expect(result.current.error).toBeNull();
  });

  it('waits for the actual claim before reading approvals on a repeated ready', async () => {
    const { api, status } = install();
    const claim = Promise.withResolvers<void>();
    api.activateSession.mockReturnValueOnce(claim.promise);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      void result.current.activateSession('thread');
      status(ready);
    });
    expect(api.listApprovals).not.toHaveBeenCalled();
    await act(async () => claim.resolve());
    expect(api.listApprovals).toHaveBeenCalledExactlyOnceWith('thread');
    expect(result.current.ownedSessionId).toBe('thread');
  });

  it.each([notOwned, disconnected])(
    'repairs a missed approval snapshot once (%s)',
    async (failure) => {
      vi.useFakeTimers();
      const { api } = install();
      api.listApprovals.mockRejectedValueOnce(failure);
      const { result } = renderHook(useOriaCoreChat);
      await act(async () => {});
      await act(async () => {
        await result.current.activateSession('thread');
      });
      expect(result.current.error).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(5000).then(() => {}));
      expect(api.listApprovals).toHaveBeenCalledTimes(2);
      expect(result.current.error).toBeNull();
      expect(api.activateSession).toHaveBeenCalledOnce();
      expect(api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it('does not publish an old approval refusal into a different conversation', async () => {
    const { api } = install();
    const previous = Promise.withResolvers<unknown[]>();
    api.listApprovals.mockReturnValueOnce(previous.promise);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      await result.current.activateSession('thread');
      await result.current.activateSession('other');
    });
    await act(async () => previous.reject(new Error('Permission denied')));
    expect(result.current.projection.activeSessionId).toBe('other');
    expect(result.current.error).toBeNull();
  });

  it('retries the same timed-out history page without another activation or a full read', async () => {
    vi.useFakeTimers();
    const { api } = install();
    const read = vi.fn(async () => page).mockRejectedValueOnce(timedOut);
    Object.assign(api, { getHistoryWindow: read, prefetchHistoryWindow: vi.fn() });
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      void result.current.activateSession('thread');
    });
    expect(result.current.error).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(5000).then(() => {}));
    expect(read).toHaveBeenCalledTimes(2);
    expect(api.getHistory).not.toHaveBeenCalled();
    expect(api.activateSession).toHaveBeenCalledOnce();
    expect(result.current.projection.messages[0]?.content).toBe('current');
    expect(result.current.hasMoreMessages).toBe(true);
  });

  it('does not mask a denied history page by silently requesting the full transcript', async () => {
    const { api } = install();
    const read = vi.fn().mockRejectedValue(new Error('Permission denied'));
    Object.assign(api, { getHistoryWindow: read });
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      expect(await result.current.activateSession('thread')).toMatchObject({ status: 'error' });
    });
    expect(result.current.error).toBe('Permission denied');
    expect(read).toHaveBeenCalledOnce();
    expect(api.getHistory).not.toHaveBeenCalled();
  });

  it('keeps legacy unpaged history available when an older main lacks the page handler', async () => {
    const { api } = install();
    const read = vi
      .fn()
      .mockRejectedValue(
        new Error(
          "Error invoking remote method 'oria-engine:get-history-window': Error: No handler registered for 'oria-engine:get-history-window'"
        )
      );
    Object.assign(api, { getHistoryWindow: read });
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      expect(await result.current.activateSession('thread')).toEqual({ status: 'success' });
    });
    expect(api.getHistory).toHaveBeenCalledExactlyOnceWith('thread');
  });

  it('keeps a later action failure when the same thread history fails', async () => {
    const { api } = install();
    const read = Promise.withResolvers<never[]>();
    api.getHistory.mockReturnValueOnce(read.promise);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      void result.current.activateSession('thread');
    });
    act(() => result.current.reportError('Quota exceeded'));
    await act(async () => read.reject(new Error('History unavailable')));
    expect(result.current.error).toBe('Quota exceeded');
  });

  it.each(['resolve', 'reject'] as const)(
    'revokes in-flight pagination on disconnect (%s)',
    async (outcome) => {
      const { api, status } = install();
      const pending = Promise.withResolvers<typeof page>();
      const read = vi.fn(async () => page);
      Object.assign(api, { getHistoryWindow: read });
      const { result } = renderHook(useOriaCoreChat);
      await act(async () => {});
      await act(async () => {
        await result.current.activateSession('thread');
      });
      read.mockReturnValueOnce(pending.promise);
      await act(async () => {
        void result.current.loadMoreMessages();
        status(restarting);
        if (outcome === 'resolve') {
          pending.resolve({
            messages: [{ role: 'user', content: 'obsolete', rowId: 1 }],
            previousCursor: 1,
          });
        } else pending.reject(new Error('Previous connection failed'));
      });
      expect(result.current.projection.messages.map((message) => message.content)).toEqual([
        'current',
      ]);
      expect(result.current.error).toBeNull();
      expect(result.current.ownedSessionId).toBeNull();
    }
  );

  it.each(['reopen', 'reconnect', 'gap'])(
    'idle after %s must not keep responding from an unpaired durable call',
    async (mode) => {
      const { api, status } = install();
      api.activateSession.mockResolvedValue({ running: false });
      const { result } = renderHook(() => {
        const chat = useOriaCoreChat();
        return { chat, activity: useOriaCoreShellActivity(chat.projection, undefined, null) };
      });
      const history = [
        { role: 'user' as const, rowId: 1, content: 'write once' },
        {
          role: 'assistant' as const,
          rowId: 2,
          content: '',
          toolCalls: [{ id: 'write-once', name: 'terminal' }],
        },
      ];
      await act(async () => {});
      if (mode === 'reopen') api.getHistory.mockResolvedValue(history);
      await act(async () => {
        await result.current.chat.activateSession('thread');
      });
      if (mode !== 'reopen') {
        const emit = api.onEvent.mock.calls[0][0];
        const frame = { ownerId: 1, session_id: 'thread', receivedAt: Date.now() };
        if (mode === 'gap')
          act(() =>
            emit({
              ...frame,
              type: 'tool.start',
              payload: { tool_id: 'write-once', name: 'terminal' },
            })
          );
        api.getHistory.mockResolvedValue(history);
        if (mode === 'reconnect') {
          act(() => {
            emit({
              ...frame,
              type: 'host.runtime-exit',
              payload: { status: 'reconnecting' },
              transportFailure: { code: 'ORIA_CORE_TRANSPORT_CLOSED', message: 'closed' },
            });
            status(restarting);
          });
          await act(async () => status(ready));
        } else
          await act(async () =>
            emit({ ...frame, type: 'session.replay_gap', payload: { running: false } })
          );
      }
      const { chat, activity } = result.current;
      expect(chat.projection.activeTurnStatus).toBe('idle');
      expect(api.submitPrompt).not.toHaveBeenCalled();
      expect(activity.isResponding).toBe(false);
      expect(activity.activeToolCall).toBeNull();
      expect(chat.projection.tools).toMatchObject([{ id: 'write-once', status: 'interrupted' }]);
    }
  );

  it('reclaims the active session when a transport exit is followed directly by ready', async () => {
    const { api, status } = install();
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      await result.current.activateSession('thread');
    });
    act(() =>
      api.onEvent.mock.calls[0][0]({
        type: 'host.runtime-exit',
        ownerId: 1,
        session_id: 'thread',
        receivedAt: Date.now(),
        payload: { status: 'reconnecting' },
        transportFailure: { code: 'ORIA_CORE_TRANSPORT_CLOSED', message: 'closed' },
      })
    );
    expect(result.current.ownedSessionId).toBeNull();
    api.activateSession.mockResolvedValueOnce({ running: true });
    await act(async () => status(ready));
    expect(api.activateSession).toHaveBeenCalledTimes(2);
    expect(result.current.projection.activeTurnStatus).toBe('running');
    expect(result.current.ownedSessionId).toBe('thread');
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('reconciles a healthy-socket replay gap with history and approvals, then keeps a newer draft', async () => {
    const { api } = install();
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      await result.current.activateSession('thread');
    });
    api.listApprovals.mockClear();
    api.getHistory.mockResolvedValueOnce([{ role: 'user', content: 'question', rowId: 1 }]);
    api.activateSession.mockResolvedValueOnce({ running: true });
    const emit = (type: string, payload: object) =>
      api.onEvent.mock.calls[0][0]({
        type,
        ownerId: 1,
        session_id: 'thread',
        receivedAt: Date.now(),
        payload,
      });
    await act(async () => {
      emit('message.delta', { text: 'before' });
      emit('session.replay_gap', { running: true });
      emit('message.delta', { text: 'before and after', recovered_prefix: true, offset: 0 });
      emit('message.delta', { text: '!' });
    });
    expect(api.activateSession).toHaveBeenCalledTimes(2);
    expect(api.listApprovals).toHaveBeenCalledWith('thread');
    expect(result.current.projection.messages.map((message) => message.content)).toEqual([
      'question',
    ]);
    expect(result.current.projection.streamingText).toBe('before and after!');
    expect(result.current.projection.activeTurnStatus).toBe('running');
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('revokes receipt access until the visible workbench session is reclaimed', async () => {
    const { api, status } = install();
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      await result.current.activateSession('thread');
    });
    expect(result.current.ownedSessionId).toBe('thread');
    const claim = Promise.withResolvers<void>();
    api.activateSession.mockReturnValueOnce(claim.promise);
    act(() => status(restarting));
    expect(result.current.ownedSessionId).toBeNull();
    await act(async () => status(ready));
    expect(result.current.ownedSessionId).toBeNull();
    await act(async () => claim.resolve());
    expect(result.current.ownedSessionId).toBe('thread');
  });

  it.each(['same', 'new turn', 'different answer', 'conflicting id'] as const)(
    'settles a completion that races a committed history row (%s)',
    async (scenario) => {
      const { api, status } = install();
      const { result } = renderHook(useOriaCoreChat);
      await act(async () => {});
      await act(async () => {
        await result.current.activateSession('thread');
      });
      const body = '1. First\n2. Second';
      api.activateSession.mockResolvedValueOnce({ running: true });
      api.getHistory.mockResolvedValueOnce([
        { role: 'user', content: 'check', rowId: 36 },
        { role: 'assistant', content: '', rowId: 37, toolCalls: [{ id: 't', name: 'terminal' }] },
        { role: 'tool', content: 'ok', tool_call_id: 't', rowId: 38 },
        { role: 'assistant', content: body, rowId: 39 },
      ]);
      act(() => status(restarting));
      await act(async () => status(ready));
      const historyTail = result.current.projection.messages.at(-1);
      expect(historyTail?.rowId).toBe(39);
      const emit = (type: string, payload: object) =>
        api.onEvent.mock.calls[0][0]({
          type,
          ownerId: 1,
          session_id: 'thread',
          receivedAt: Date.now(),
          payload,
        });
      act(() => {
        if (scenario === 'new turn') emit('message.start', {});
        emit('message.complete', {
          text: scenario === 'different answer' ? 'other' : body,
          ...(scenario === 'conflicting id' ? { row_id: 40 } : {}),
          metadata: { recovered: true },
        });
      });
      const final = result.current.projection.messages.filter(
        (m) => m.role === 'assistant' && m.content
      );
      expect(final).toHaveLength(scenario === 'same' ? 1 : 2);
      if (scenario === 'same') {
        expect(final[0]).toMatchObject({
          rowId: 39,
          content: body,
          status: 'complete',
          metadata: { recovered: true },
        });
        expect(final[0].turnSegments).toEqual(historyTail?.turnSegments);
      }
      expect(result.current.projection.activeTurnStatus).toBe('complete');
      expect(api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it.each(['running', 'finished', 'crashed'] as const)(
    'waits for authoritative state on a transport-only interruption (%s)',
    async (outcome) => {
      const { api, status } = install();
      const { result } = renderHook(useOriaCoreChat);
      await act(async () => {});
      await act(async () => {
        await result.current.activateSession('thread');
      });
      act(() => {
        api.onEvent.mock.calls[0][0]({
          type: 'host.runtime-exit',
          ownerId: 1,
          session_id: 'thread',
          receivedAt: Date.now(),
          payload: { status: 'reconnecting' },
          transportFailure: { code: 'ORIA_CORE_TRANSPORT_CLOSED', message: 'closed' },
        });
        status(restarting);
      });
      expect(result.current.projection.activeTurnStatus).toBe('reconnecting');
      api.activateSession.mockResolvedValueOnce({ running: outcome === 'running' });
      await act(async () => status(outcome === 'crashed' ? { ...ready, state: 'crashed' } : ready));
      expect(result.current.projection.activeTurnStatus).toBe(
        outcome === 'crashed' ? 'interrupted' : outcome === 'running' ? 'running' : 'idle'
      );
      expect(api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it.each([false, true])(
    'uses the resumed running=%s over the interrupted turn and an obsolete catalog',
    async (running) => {
      const { api, status } = install();
      const { result } = renderHook(useOriaCoreChat);
      await act(async () => {});
      await act(async () => {
        await result.current.activateSession('thread');
      });
      act(() => {
        api.onEvent.mock.calls[0][0]({
          type: 'host.runtime-exit',
          ownerId: 1,
          session_id: 'thread',
          receivedAt: Date.now() - 100,
          payload: { status: 'interrupted' },
        });
        status(restarting);
      });
      expect(result.current.projection.activeTurnStatus).toBe('interrupted');
      api.listSessions.mockImplementation(async ({ archived }) =>
        archived === 'only' ? [] : [{ ...row, running: !running }]
      );
      api.activateSession.mockResolvedValueOnce({ running });
      await act(async () => status(ready));
      expect(result.current.projection.activeTurnStatus).toBe(running ? 'running' : 'idle');
      expect(result.current.projection.sessions[0].running).toBe(running);
      expect(api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['message.complete', true, 'complete'],
    ['message.start', false, 'running'],
  ] as const)('keeps a newer %s while history is loading', async (type, running, expected) => {
    const { api } = install();
    const read = Promise.withResolvers<never[]>();
    api.activateSession.mockResolvedValueOnce({ running });
    api.getHistory.mockReturnValueOnce(read.promise);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      void result.current.activateSession('thread');
    });
    expect(api.getHistory).toHaveBeenCalledOnce();
    await act(async () => {
      api.onEvent.mock.calls[0][0]({
        type,
        ownerId: 1,
        session_id: 'thread',
        receivedAt: Date.now(),
        payload: { text: 'answer' },
      });
      read.resolve([]);
    });
    expect(result.current.projection.activeTurnStatus).toBe(expected);
    expect(result.current.projection.sessions[0].running).toBe(!running);
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('drops a pending activation after a new connection has reclaimed the same session', async () => {
    const { api, status } = install();
    const read = Promise.withResolvers<never[]>();
    api.activateSession
      .mockResolvedValueOnce({ running: true })
      .mockResolvedValueOnce({ running: false });
    api.getHistory.mockReturnValueOnce(read.promise);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      void result.current.activateSession('thread');
    });
    await act(async () => {
      status(restarting);
      status(ready);
    });
    expect(api.activateSession).toHaveBeenCalledTimes(2);
    await act(async () => read.resolve([]));
    expect(result.current.projection.activeTurnStatus).toBe('idle');
    expect(result.current.projection.sessions[0].running).toBe(false);
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it.each(['resolve', 'reject'] as const)(
    'lets a pushed ready own startup when getStatus is late (%s)',
    async (outcome) => {
      const { api, status, offEvent, offStatus } = install();
      const snapshot = Promise.withResolvers<OriaCoreRuntimeStatusView>();
      api.getStatus.mockReturnValueOnce(snapshot.promise);
      window.history.replaceState({}, '', '/?sessionId=thread');
      const { result, unmount } = renderHook(useOriaCoreChat);
      await act(async () => status(ready));
      expect(result.current.projection.activeSessionId).toBe('thread');
      await act(async () => snapshot[outcome](restarting));
      expect(result.current.projection.status.state).toBe('ready');
      expect(result.current.error).toBeNull();
      expect(api.listSessions).toHaveBeenCalledTimes(2);
      expect(api.activateSession).toHaveBeenCalledOnce();
      expect(api.onEvent).toHaveBeenCalledOnce();
      expect(api.onStatus).toHaveBeenCalledOnce();
      unmount();
      expect(offEvent).toHaveBeenCalledOnce();
      expect(offStatus).toHaveBeenCalledOnce();
    }
  );

  it.each(['resolve', 'reject'] as const)(
    'invalidates the old catalog immediately on disconnect (%s)',
    async (outcome) => {
      const { api, status } = install();
      const read = Promise.withResolvers<OriaCoreSessionView[]>();
      api.listSessions.mockReturnValueOnce(read.promise);
      const { result } = renderHook(useOriaCoreChat);
      await act(async () => {});
      act(() => status(restarting));
      await act(async () => {
        if (outcome === 'resolve') read.resolve([{ ...row, title: 'obsolete' }]);
        else read.reject(new Error('error from previous connection'));
      });
      expect(result.current.sessionsAreAuthoritative).toBe(false);
      expect(result.current.error).toBeNull();
      await act(async () => status(ready));
      expect(result.current.sessionsAreAuthoritative).toBe(true);
      expect(result.current.projection.sessions[0].title).toBe('Thread');
      expect(api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it('lets ready supersede a pending fallback and preserves a later user error across reconnect', async () => {
    vi.useFakeTimers();
    const { api, status } = install();
    api.listSessions.mockRejectedValueOnce(disconnected);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(result.current.error).toBeNull();
    act(() => result.current.reportError('Permission denied'));
    await act(async () => {
      status(restarting);
      status(ready);
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(result.current.error).toBe('Permission denied');
    expect(result.current.sessionsAreAuthoritative).toBe(true);
    expect(api.listSessions).toHaveBeenCalledTimes(4);
    expect(api.getStatus).toHaveBeenCalledOnce();
    expect(api.reconcileProfileHandoffs).toHaveBeenCalledOnce();
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('recovers a failed list without a status notification and reclaims active ownership once', async () => {
    vi.useFakeTimers();
    const { api, status } = install();
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      await result.current.activateSession('thread');
    });
    api.listSessions.mockRejectedValueOnce(new Error('Oria Engine is not ready (restarting)'));
    await act(async () => {
      status(restarting);
      status(ready);
    });
    expect(result.current.error).toBeNull();
    expect(api.activateSession).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.sessionsAreAuthoritative).toBe(true);
    expect(result.current.error).toBeNull();
    expect(api.getStatus).toHaveBeenCalledTimes(2);
    expect(api.activateSession).toHaveBeenCalledTimes(2);
    expect(api.getHistory).toHaveBeenCalledTimes(2);
    expect(api.reconcileProfileHandoffs).toHaveBeenCalledOnce();
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('keeps a business refusal visible and does not retry it', async () => {
    vi.useFakeTimers();
    const { api } = install();
    api.listSessions.mockRejectedValueOnce(new Error('Permission denied'));
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.error).toBe('Permission denied');
    expect(api.getStatus).toHaveBeenCalledOnce();
    expect(api.listSessions).toHaveBeenCalledTimes(2);
  });

  it('bounds a lost-status fallback and clears it on unmount', async () => {
    vi.useFakeTimers();
    const { api } = install();
    const writeLog = vi.fn(async () => {});
    vi.stubGlobal('electronAPI', { oriaCore: api, logger: { writeLog } });
    api.listSessions.mockRejectedValue(disconnected);
    const { result, unmount } = renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(result.current.error).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(30000).then(() => {}));
    expect(api.listSessions).toHaveBeenCalledTimes(4);
    expect(api.getStatus).toHaveBeenCalledTimes(2);
    expect(result.current.sessionsAreAuthoritative).toBe(false);
    expect(result.current.error).toMatch(/connection.*interrupted|连接.*中断/i);
    expect(writeLog).toHaveBeenCalledWith('error', 'renderer', 'Renderer failure', {
      context: 'catalog',
      code: 'connectionLost',
    });
    expect(JSON.stringify(writeLog.mock.calls)).not.toContain('1006');
    unmount();
    const second = renderHook(useOriaCoreChat);
    await act(async () => {});
    second.unmount();
    await vi.advanceTimersByTimeAsync(30000);
    expect(api.listSessions).toHaveBeenCalledTimes(6);
  });

  it('does not let an old approval failure overwrite the replacement snapshot or a user error', async () => {
    const { api, status } = install();
    const approval = Promise.withResolvers<unknown[]>();
    api.listApprovals.mockReturnValueOnce(approval.promise);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    await act(async () => {
      await result.current.activateSession('thread');
    });
    act(() => result.current.reportError('Quota exceeded'));
    await act(async () => {
      status(restarting);
      status(ready);
      status(ready);
    });
    expect(api.listApprovals).toHaveBeenCalledTimes(2);
    expect(api.getHistory).toHaveBeenCalledTimes(2);
    await act(async () => approval.reject(disconnected));
    expect(result.current.error).toBe('Quota exceeded');
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });
});

describe('mixed renderer and bridge versions', () => {
  const oldSchema = new Error(
    "Error invoking remote method 'oria-engine:list-sessions': Error: Invalid Oria Core session list options."
  );
  it.each([true, false])(
    'negotiates nullableSessionListProfile=%s once before both pages',
    async (supported) => {
      const { api } = install();
      const getIpcProtocol = vi.fn(async () => ({
        version: 1,
        capabilities: { nullableSessionListProfile: supported, futureFeature: true },
      }));
      Object.assign(api, { getIpcProtocol });
      api.listProfiles.mockResolvedValue(['work']);
      api.listSessions.mockResolvedValue([]);
      const { result } = renderHook(useOriaCoreChat);
      await act(async () => {});
      expect(result.current.sessionsAreAuthoritative).toBe(true);
      expect(api.listSessions.mock.calls.map(([options]) => options)).toEqual([
        { profile: supported ? null : 'default', archived: 'exclude' },
        { profile: supported ? null : 'default', archived: 'only' },
        { profile: 'work', archived: 'exclude' },
        { profile: 'work', archived: 'only' },
      ]);
      await act(async () => result.current.reloadSessions());
      expect(getIpcProtocol).toHaveBeenCalledOnce();
    }
  );
  it('uses the string default on a newer preload with a pre-negotiation main process', async () => {
    const { api } = install();
    const getIpcProtocol = vi
      .fn()
      .mockRejectedValue(
        new Error(
          "Error invoking remote method 'oria-engine:get-ipc-protocol': Error: No handler registered for 'oria-engine:get-ipc-protocol'"
        )
      );
    Object.assign(api, { getIpcProtocol });
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(result.current.sessionsAreAuthoritative).toBe(true);
    expect(getIpcProtocol).toHaveBeenCalledOnce();
    expect(api.listSessions.mock.calls.map(([options]) => options.profile)).toEqual([
      'default',
      'default',
    ]);
  });
  it('does not dispatch old pages or carry negotiation across a bridge replacement', async () => {
    const { api } = install();
    const pending = Promise.withResolvers<unknown>();
    const getIpcProtocol = vi.fn(() => pending.promise);
    Object.assign(api, { getIpcProtocol });
    const first = renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(getIpcProtocol).toHaveBeenCalledOnce();
    expect(api.listSessions).not.toHaveBeenCalled();
    first.unmount();
    const replacement = install();
    Object.assign(replacement.api, {
      getIpcProtocol: async () => ({ version: 1, capabilities: {} }),
    });
    renderHook(useOriaCoreChat);
    await act(async () =>
      pending.resolve({ version: 1, capabilities: { nullableSessionListProfile: true } })
    );
    expect(api.listSessions).not.toHaveBeenCalled();
    expect(replacement.api.listSessions.mock.calls.map(([options]) => options.profile)).toEqual([
      'default',
      'default',
    ]);
  });
  it('does not reinterpret validation errors after a successful negotiation', async () => {
    const { api } = install();
    Object.assign(api, {
      getIpcProtocol: async () => ({
        version: 1,
        capabilities: { nullableSessionListProfile: true },
      }),
    });
    api.listSessions.mockRejectedValue(oldSchema);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(result.current.sessionsAreAuthoritative).toBe(false);
    expect(api.listSessions.mock.calls.map(([options]) => options.profile)).toEqual([null, null]);
  });
  it.each([
    null,
    { version: 2, capabilities: { nullableSessionListProfile: true } },
    { version: '1', capabilities: { nullableSessionListProfile: true } },
    { version: 1, capabilities: { nullableSessionListProfile: 'false' } },
    { version: 1, capabilities: null },
  ])(
    'rejects an incompatible or malformed IPC advertisement %j without widening scopes',
    async (protocol) => {
      const { api } = install();
      Object.assign(api, { getIpcProtocol: async () => protocol });
      api.listProfiles.mockResolvedValue(['work']);
      const { result } = renderHook(useOriaCoreChat);
      await act(async () => {});
      expect(result.current.sessionsAreAuthoritative).toBe(false);
      expect(formatOriaCoreComposerError(result.current.error!, 'zh')).toContain('版本不兼容');
      expect(formatOriaCoreComposerError(result.current.error!, 'en')).toContain(
        'check for updates'
      );
      expect(api.listSessions).not.toHaveBeenCalled();
    }
  );
  it('never lets a malformed profile enumeration trigger an aggregate call', async () => {
    const { api } = install();
    api.listProfiles.mockResolvedValue([undefined as unknown as string]);
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(result.current.sessionsAreAuthoritative).toBe(false);
    expect(api.listSessions.mock.calls.map(([options]) => options.profile)).toEqual([null, null]);
  });
  it('preserves a handshake refusal and lets an explicit refresh renegotiate', async () => {
    const { api } = install();
    const getIpcProtocol = vi
      .fn()
      .mockRejectedValueOnce(new Error('Permission denied'))
      .mockResolvedValue({
        version: 1,
        capabilities: { nullableSessionListProfile: true },
      });
    Object.assign(api, { getIpcProtocol });
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(result.current.error).toBe('Permission denied');
    expect(api.listSessions).not.toHaveBeenCalled();
    await act(async () => result.current.reloadSessions());
    expect(result.current.sessionsAreAuthoritative).toBe(true);
    expect(getIpcProtocol).toHaveBeenCalledTimes(2);
    expect(api.listSessions).toHaveBeenCalledTimes(2);
  });

  it('recovers both pages once and remembers the legacy default encoding only for this bridge', async () => {
    const { api } = install();
    api.listSessions.mockImplementation(async ({ profile, archived }) => {
      if (profile === null) throw oldSchema;
      if (profile !== 'default') throw new Error('Unexpected unscoped request');
      return archived === 'only' ? [] : [row];
    });
    const first = renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(first.result.current.error).toBeNull();
    expect(first.result.current.sessionsAreAuthoritative).toBe(true);
    expect(first.result.current.projection.sessions).toEqual([
      expect.objectContaining({ sessionId: 'thread', profile: null }),
    ]);
    expect(api.listSessions).toHaveBeenCalledTimes(4);
    api.listSessions.mockClear();
    await act(async () => first.result.current.reloadSessions());
    expect(api.listSessions.mock.calls.map(([options]) => options)).toEqual([
      { profile: 'default', archived: 'exclude' },
      { profile: 'default', archived: 'only' },
    ]);
    expect(api.submitPrompt).not.toHaveBeenCalled();
    first.unmount();
    const next = install();
    renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(next.api.listSessions).toHaveBeenCalledTimes(2);
    expect(next.api.listSessions.mock.calls[0][0].profile).toBeNull();
  });
  it('never retries a rejected named scope as default or as an aggregate', async () => {
    const { api } = install();
    api.listProfiles.mockResolvedValue(['work']);
    api.listSessions.mockImplementation(async ({ profile }) => {
      if (profile === 'work') throw oldSchema;
      return [];
    });
    const { result } = renderHook(useOriaCoreChat);
    await act(async () => {});
    expect(result.current.sessionsAreAuthoritative).toBe(false);
    expect(result.current.error).toBeTruthy();
    expect(api.listSessions.mock.calls.map(([options]) => options.profile)).toEqual([
      null,
      null,
      'work',
      'work',
    ]);
  });
});
