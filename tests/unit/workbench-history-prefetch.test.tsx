import { StrictMode } from 'react';
import { act, cleanup, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWelcomeRecommendations } from '../../src/modules/oria-shell/components/useWelcomeRecommendations';
import { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import type { OriaCoreSessionView } from '../../src/modules/oria-shell/model/types';

const question = '为什么切换账号会清空购物车？';
const page = {
  messages: [{ role: 'user' as const, content: question, rowId: 12 }],
  previousCursor: 12,
};

function session(id: string): OriaCoreSessionView {
  return {
    sessionId: id,
    storedSessionId: `stored-${id}`,
    profile: null,
    parentSessionId: null,
    title: id,
    workspaceKind: 'projectless',
    cwd: null,
    updatedAt: new Date(Date.now() - 1000).toISOString(),
    pinned: false,
    semanticArchive: null,
  };
}

function install(listed: OriaCoreSessionView) {
  const api = {
    listProfiles: async () => [],
    listSessions: vi.fn(async ({ archived }: { archived: string }) =>
      archived === 'only' ? [] : [listed]
    ),
    listProfileHandoffWorkflows: async () => ({ workflows: [], handoffs: [], tombstones: [] }),
    reconcileProfileHandoffs: async () => ({}),
    getStatus: async () => ({ state: 'ready', version: 'test', commit: 'test' }),
    onEvent: () => () => {},
    onStatus: () => () => {},
    activateSession: vi.fn(async () => {}),
    getHistoryWindow: vi.fn(async () => ({
      messages: [{ role: 'assistant', content: 'Fresh history', rowId: 13 }],
      previousCursor: null,
    })),
    prefetchHistoryWindow: vi.fn(async () => page),
    listApprovals: vi.fn(async () => []),
  };
  vi.stubGlobal('electronAPI', { oriaCore: api });
  return api;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Workbench history prefetch', () => {
  it('yields after one preview, rechecks the selected session and cancels pending work on unmount', async () => {
    const rows = ['one', 'two', 'three'].map(session);
    const api = install(rows[0]);
    api.listSessions.mockImplementation(async ({ archived }) => (archived === 'only' ? [] : rows));
    const idle = vi.fn((_run: () => void) => 11);
    const cancel = vi.fn();
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', cancel);
    const { result, unmount } = renderHook(useOriaCoreChat);
    await waitFor(() => expect(result.current.sessionsAreAuthoritative).toBe(true));
    const [first, second, third] = rows.map((row) =>
      result.current.prefetchSessionHistory(row.sessionId)
    );
    await first;
    expect(api.prefetchHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: 'one' });
    expect(idle).toHaveBeenCalledOnce();
    await act(async () => {
      await result.current.activateSession('two');
    });
    idle.mock.calls[0][0]();
    await second;
    expect(api.prefetchHistoryWindow).toHaveBeenCalledOnce();
    expect(idle).toHaveBeenCalledTimes(2);
    unmount();
    await third;
    expect(cancel).toHaveBeenCalledWith(11);
    expect(api.prefetchHistoryWindow).toHaveBeenCalledOnce();
  });

  it('reads two profile pairs together and waits before dispatching the next pair', async () => {
    const api = install(session('profiles'));
    Object.assign(api, { listProfiles: async () => ['work', 'personal'] });
    const first = Promise.withResolvers<OriaCoreSessionView[]>();
    api.listSessions.mockReturnValueOnce(first.promise);
    const { result } = renderHook(useOriaCoreChat);
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(4));
    expect(result.current.sessionsAreAuthoritative).toBe(false);
    expect(api.listSessions.mock.calls.flat()).toContainEqual({
      profile: 'work',
      archived: 'only',
    });
    await act(async () => first.resolve([]));
    expect(api.listSessions).toHaveBeenCalledTimes(6);
    expect(result.current.sessionsAreAuthoritative).toBe(true);
  });

  it('shares the welcome read with recent history and still claims ownership before hydration', async () => {
    const row = session('warm-preview');
    const api = install(row);
    const read = Promise.withResolvers<typeof page>();
    api.prefetchHistoryWindow.mockReturnValueOnce(read.promise);
    const { result } = renderHook(() => {
      const chat = useOriaCoreChat();
      const welcome = useWelcomeRecommendations(
        'zh',
        chat.sessionsAreAuthoritative ? chat.projection.sessions : [],
        []
      );
      return { chat, welcome };
    });
    await waitFor(() => expect(result.current.welcome.pending).toBe(true));
    const warm = result.current.chat.prefetchSessionHistory(row.sessionId);
    expect(api.prefetchHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: row.sessionId });
    await act(async () => {
      read.resolve(page);
      await warm;
    });
    expect(result.current.welcome.items[0]?.title).toBe(question);
    expect(api.activateSession).not.toHaveBeenCalled();
    expect(api.listApprovals).not.toHaveBeenCalled();
    const activate = Promise.withResolvers<void>();
    api.activateSession.mockReturnValueOnce(activate.promise);
    let opened!: Promise<unknown>;
    act(() => {
      opened = result.current.chat.activateSession(row.sessionId);
    });
    expect(result.current.chat.projection.messages[0]?.content).toBe(question);
    expect(result.current.chat.hasMoreMessages).toBe(true);
    expect(api.getHistoryWindow).not.toHaveBeenCalled();
    await act(async () => {
      activate.resolve();
      await opened;
    });
    expect(api.activateSession).toHaveBeenCalledExactlyOnceWith(row.sessionId);
    expect(api.getHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: row.sessionId });
    expect(result.current.chat.projection.messages[0]?.content).toBe('Fresh history');
    expect(api.listApprovals).toHaveBeenCalledWith(row.sessionId);
  });

  it('avoids duplicate StrictMode reads and refreshes settled evidence on focus', async () => {
    const row = { ...session('strict-preview'), workspaceKind: 'project' as const, cwd: '/Atlas' };
    const api = install(row);
    const getStatus = vi.fn(async () => ({ changedFiles: [], stagedFiles: [] }));
    vi.stubGlobal('electronAPI', { oriaCore: api, gitPanel: { getStatus } });
    const { result } = renderHook(() => useWelcomeRecommendations('zh', [row], []), {
      wrapper: StrictMode,
    });
    await waitFor(() => expect(result.current.items[0]?.title).toBe(question));
    expect(api.prefetchHistoryWindow).toHaveBeenCalledOnce();
    expect(getStatus).toHaveBeenCalledOnce();
    api.prefetchHistoryWindow.mockResolvedValueOnce({ messages: [], previousCursor: 12 });
    fireEvent.focus(window);
    await waitFor(() => expect(result.current.items).toEqual([]));
    expect(api.prefetchHistoryWindow).toHaveBeenCalledTimes(2);
    expect(getStatus).toHaveBeenCalledTimes(2);
  });

  it('isolates a replacement bridge even with identical session metadata', async () => {
    const row = session('bridge-change');
    const old = Promise.withResolvers<typeof page>();
    const previous = install(row);
    previous.prefetchHistoryWindow.mockReturnValueOnce(old.promise);
    const { result, rerender } = renderHook(() => useWelcomeRecommendations('zh', [row], []));
    const current = install(row);
    rerender();
    await waitFor(() => expect(result.current.items[0]?.title).toBe(question));
    expect(previous.prefetchHistoryWindow).toHaveBeenCalledOnce();
    expect(current.prefetchHistoryWindow).toHaveBeenCalledOnce();
    await act(async () => old.resolve({ messages: [], previousCursor: 12 }));
    expect(result.current.items[0]?.title).toBe(question);
  });

  it('releases timed-out and failed reads for retry without accepting late results', async () => {
    vi.useFakeTimers();
    const row = session('hang');
    const api = install(row);
    const stalled = Promise.withResolvers<typeof page>();
    api.prefetchHistoryWindow
      .mockReturnValueOnce(stalled.promise)
      .mockRejectedValueOnce(new Error('session unavailable'));
    const { result } = renderHook(() => useWelcomeRecommendations('zh', [row], []));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(result.current.pending).toBe(false);
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(result.current.items).toEqual([]);
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(api.prefetchHistoryWindow).toHaveBeenCalledTimes(3);
    expect(result.current.items[0]?.title).toBe(question);
    await act(async () => stalled.resolve({ messages: [], previousCursor: 12 }));
    expect(result.current.items[0]?.title).toBe(question);
  });

  it('skips an immediately discarded legacy effect without sharing owner-only reads', async () => {
    const row = session('legacy');
    const getHistoryWindow = vi.fn(async () => page);
    vi.stubGlobal('electronAPI', { oriaCore: { getHistoryWindow } });
    const { result } = renderHook(() => useWelcomeRecommendations('zh', [row], []), {
      wrapper: StrictMode,
    });
    await waitFor(() => expect(result.current.items[0]?.title).toBe(question));
    expect(getHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: row.sessionId });
  });

  it('does not warm unrelated sessions in a detached window on a legacy bridge', async () => {
    vi.useFakeTimers();
    const row = session('legacy-unrelated');
    const api = install(row);
    const getHistory = vi.fn(async () => page.messages);
    Object.assign(api, { prefetchHistoryWindow: undefined, getHistory });
    const original = window.location.href;
    window.history.replaceState(null, '', '?windowType=thread');
    try {
      const { result } = renderHook(useOriaCoreChat);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(result.current.sessionsAreAuthoritative).toBe(true);
      expect(result.current.projection.sessions).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(getHistory).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, '', original);
    }
  });

  it('starts a new read after the gateway restarts on the same renderer bridge', async () => {
    const row = session('gateway-restart');
    const api = install(row);
    let status!: (value: { state: string }) => void;
    Object.assign(api, {
      onStatus: (listener: typeof status) => {
        status = listener;
        return () => {};
      },
    });
    const old = Promise.withResolvers<typeof page>();
    api.prefetchHistoryWindow.mockReturnValueOnce(old.promise);
    const { result } = renderHook(useOriaCoreChat);
    await waitFor(() => expect(result.current.sessionsAreAuthoritative).toBe(true));
    const pending = result.current.prefetchSessionHistory(row.sessionId);
    await act(async () => status({ state: 'restarting' }));
    await result.current.prefetchSessionHistory(row.sessionId);
    expect(api.prefetchHistoryWindow).toHaveBeenCalledOnce();
    await act(async () => status({ state: 'ready' }));
    const fresh = result.current.prefetchSessionHistory(row.sessionId);
    expect(api.prefetchHistoryWindow).toHaveBeenCalledTimes(2);
    old.resolve({ messages: [], previousCursor: 12 });
    await Promise.all([pending, fresh]);
    const claim = Promise.withResolvers<void>();
    api.activateSession.mockReturnValueOnce(claim.promise);
    let opened!: Promise<unknown>;
    act(() => {
      opened = result.current.activateSession(row.sessionId);
    });
    expect(result.current.projection.messages[0]?.content).toBe(question);
    await act(async () => {
      claim.resolve();
      await opened;
    });
  });

  it.each(['storedSessionId', 'profile', 'updatedAt'] as const)(
    'does not reuse a pending read when %s changes under the same public id',
    async (field) => {
      const row = session('replacement');
      const api = install(row);
      const old = Promise.withResolvers<typeof page>();
      api.prefetchHistoryWindow.mockReturnValueOnce(old.promise);
      const { result, rerender } = renderHook(
        (latest) => useWelcomeRecommendations('zh', [latest], []),
        { initialProps: row }
      );
      rerender({ ...row, [field]: field === 'updatedAt' ? new Date().toISOString() : 'other' });
      await waitFor(() => expect(result.current.items[0]?.title).toBe(question));
      expect(api.prefetchHistoryWindow).toHaveBeenCalledTimes(2);
      await act(async () => old.resolve({ messages: [], previousCursor: 12 }));
      expect(result.current.items[0]?.title).toBe(question);
    }
  );

  it.each([true, false])(
    'drops superseded warm pages, settled before refresh = %s',
    async (early) => {
      const row = session(`superseded-${early}`);
      const api = install(row);
      const old = Promise.withResolvers<typeof page>();
      api.prefetchHistoryWindow.mockReturnValueOnce(old.promise);
      const { result } = renderHook(useOriaCoreChat);
      await waitFor(() => expect(result.current.sessionsAreAuthoritative).toBe(true));
      const warm = result.current.prefetchSessionHistory(row.sessionId);
      if (early) {
        old.resolve(page);
        await warm;
      }
      api.listSessions.mockImplementation(async ({ archived }) =>
        archived === 'only' ? [] : [{ ...row, storedSessionId: 'replacement' }]
      );
      await act(() => result.current.reloadSessions());
      if (!early) {
        old.resolve(page);
        await warm;
      }
      const claim = Promise.withResolvers<void>();
      api.activateSession.mockReturnValueOnce(claim.promise);
      let opened!: Promise<unknown>;
      act(() => {
        opened = result.current.activateSession(row.sessionId);
      });
      expect(result.current.projection.messages).toEqual([]);
      await act(async () => {
        claim.resolve();
        await opened;
      });
    }
  );
});
