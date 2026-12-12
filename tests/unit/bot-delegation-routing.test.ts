import { botShellPromptWithContext } from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBotShell } from '../../src/modules/bot-shell/hooks/useBotShell';
import {
  projectBotHistory,
  selectBotThread,
} from '../../src/modules/bot-shell/model/botProjection';
import { saveBotAppearance } from '../../src/modules/bot-shell/model/botAppearance';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import type {
  BotHistoryMessage,
  BotHostEvent,
  BotProfile,
  BotSession,
} from '../../src/modules/bot-shell/model/types';

const session = (sessionId: string, profile: string | null, title = 'Bot Chat'): BotSession => ({
  sessionId,
  storedSessionId: sessionId,
  profile,
  title,
  updatedAt: profile === null ? '2026-11-28T02:00:00Z' : '2026-11-28T01:00:00Z',
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
  parentSessionId: null,
  pinned: false,
  source: 'desktop',
  archived: false,
  semanticArchive: null,
});
const profiles: BotProfile[] = [
  { profile: null, name: 'Default' },
  { profile: 'research-v2', name: 'Research', description: 'Find primary sources' },
  { profile: 'writer', name: 'Writer', description: 'Draft the report' },
  { profile: 'council', name: 'Council', kind: 'group' },
];
function setup(catalog = profiles) {
  const listeners = new Set<(event: BotHostEvent) => void>();
  const histories: Record<string, BotHistoryMessage[]> = {
    chief: [{ role: 'assistant', content: 'Ready', rowId: 1 }],
    research: [{ role: 'assistant', content: 'Earlier work', rowId: 2 }],
  };
  const host = {
    sessions: [session('chief', null), session('research', 'research-v2')],
    histories,
    listenerCount: () => listeners.size,
    api: {
      listProfiles: vi.fn(async () => catalog.flatMap((p) => (p.profile ? [p.profile] : []))),
      getProfileCatalog: vi.fn(async () => ({ activeProfile: null, profiles: catalog })),
      listSessions: vi.fn(async () => host.sessions),
      createSession: vi.fn(async (input: { profile?: string | null; title?: string }) => {
        const created = session('created-dm', input.profile ?? null, input.title);
        host.sessions.push(created);
        return created;
      }),
      activateSession: vi.fn(async (_id: string) => ({})),
      getHistory: vi.fn(async (id: string): Promise<BotHistoryMessage[]> => histories[id] ?? []),
      submitPrompt: vi.fn(async (_input: { sessionId: string; text: string }) => ({
        accepted: true,
      })),
      onEvent: vi.fn((listener: (event: BotHostEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
    },
    emit(type: string, payload: unknown, sessionId: string | undefined = 'chief') {
      act(() =>
        listeners.forEach((listener) =>
          listener({
            type,
            payload,
            session_id: sessionId,
            ownerId: 1,
            receivedAt: Date.now(),
          })
        )
      );
    },
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore: host.api, oriaCoreRuntime: host.api },
  });
  return host;
}
const openChief = async () => {
  const hook = renderHook(() => useBotShell());
  await waitFor(() => expect(hook.result.current.thread.loaded).toBe(true));
  return hook;
};
function installStatus(host: ReturnType<typeof setup>) {
  const listeners = new Set<(status: { state: string }) => void>();
  const onStatus = vi.fn((receive: (status: { state: string }) => void) => {
    listeners.add(receive);
    return () => listeners.delete(receive);
  });
  Object.assign(host.api, { onStatus });
  return {
    onStatus,
    listeners,
    emit: (state: string) => act(() => listeners.forEach((listener) => listener({ state }))),
  };
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetBotRuntimePersistence();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('Wave 2A Bot recovery', () => {
  it('replaces the interrupted draft with the validated prefix while still hydrating the missing history', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    const turn = { turn_id: 'resumed-turn' };
    host.emit('message.delta', { ...turn, text: 'before' });
    status.emit('restarting');
    expect(result.current.thread.messages.at(-1)?.text).toBe('before');
    host.histories.chief.push({ role: 'user', content: 'Question', rowId: 2 });
    host.api.activateSession.mockImplementationOnce(async () => {
      host.emit('message.delta', {
        ...turn,
        text: 'before after',
        offset: 0,
        recovered_prefix: true,
      });
      return { running: true };
    });
    status.emit('ready');
    await waitFor(() => expect(result.current.thread.historyRevision).toBe(2));
    expect(result.current.thread.messages.map((message) => message.text)).toEqual([
      'Ready',
      'Question',
    ]);
    expect(result.current.thread).toMatchObject({
      draft: 'before after',
      running: true,
      error: null,
    });
    host.emit('message.delta', { ...turn, text: '!' });
    expect(result.current.thread.draft).toBe('before after!');
    host.histories.chief.push({ role: 'assistant', content: 'before after!', rowId: 3 });
    host.emit('message.complete', { ...turn, text: 'before after!' });
    await waitFor(() => expect(result.current.thread.historyRevision).toBe(3));
    expect(result.current.thread.messages.map((message) => message.text)).toEqual([
      'Ready',
      'Question',
      'before after!',
    ]);
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('recovers a failed initial catalog on ready without resubscribing or repeating actions', async () => {
    const host = setup();
    const status = installStatus(host);
    host.api.listSessions.mockRejectedValueOnce(new Error('WebSocket closed (1006)'));
    const { result, unmount } = renderHook(() => useBotShell());
    await act(async () => {});
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(true);
    status.emit('ready');
    status.emit('ready');
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(result.current.error).toBeNull();
    expect(host.api.listSessions).toHaveBeenCalledTimes(2);
    expect(host.api.activateSession).toHaveBeenCalledExactlyOnceWith('chief');
    expect(host.api.onEvent).toHaveBeenCalledOnce();
    expect(status.onStatus).toHaveBeenCalledOnce();
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
    unmount();
    expect(status.listeners.size).toBe(0);
    expect(host.listenerCount()).toBe(0);
  });

  it('handles a late startup rejection after ready and bounds retries if the gateway stays down', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const host = setup();
    const status = installStatus(host);
    const initial = Promise.withResolvers<BotSession[]>();
    host.api.listSessions.mockReturnValueOnce(initial.promise);
    const { result } = renderHook(() => useBotShell());
    status.emit('ready');
    await act(async () => initial.reject(new Error('Oria Engine is not ready (starting)')));
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(result.current.thread.loaded).toBe(true);
    expect(host.api.listSessions).toHaveBeenCalledTimes(2);
    host.api.listSessions.mockRejectedValue(new Error('Gateway socket is closed'));
    await act(async () => {
      void result.current.refresh();
    });
    expect(result.current.error).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeTruthy();
    expect(host.api.listSessions).toHaveBeenCalledTimes(4);
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('holds the initial spinner across starting and rejects an old catalog after ready', async () => {
    const host = setup();
    const status = installStatus(host);
    const old = Promise.withResolvers<BotSession[]>();
    host.api.listSessions.mockReturnValueOnce(old.promise);
    const { result } = renderHook(() => useBotShell());
    status.emit('starting');
    await act(async () => old.resolve([session('obsolete', null)]));
    expect(result.current.loading).toBe(true);
    expect(host.api.activateSession).not.toHaveBeenCalled();
    await act(async () => status.emit('ready'));
    expect(host.api.activateSession).toHaveBeenCalledExactlyOnceWith('chief');
    expect(result.current.thread.loaded).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it.each(['listProfiles', 'listSessions', 'getProfileCatalog'] as const)(
    'bounds a stalled initial %s IPC and keeps ownership checks in place',
    async (method) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const host = setup();
      const stalled = Promise.withResolvers<never>();
      host.api[method].mockReturnValueOnce(stalled.promise);
      const { result } = renderHook(() => useBotShell());
      await act(() => vi.advanceTimersByTimeAsync(19_999));
      expect(result.current.loading).toBe(true);
      expect(host.api.activateSession).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current.loading).toBe(false);
      expect(host.api[method]).toHaveBeenCalledOnce();
      if (method === 'getProfileCatalog') {
        expect(result.current.error).toBeNull();
        expect(result.current.allCards.find((card) => card.profile === 'writer')).toBeTruthy();
      } else {
        expect(result.current.error).toBeTruthy();
        expect(host.api.activateSession).not.toHaveBeenCalled();
        await act(async () => result.current.refresh());
      }
      expect(result.current.thread.loaded).toBe(true);
      expect(result.current.error).toBeNull();
      await act(async () => stalled.reject(new Error('obsolete bridge failure')));
      expect(result.current.error).toBeNull();
      expect(host.api.activateSession).toHaveBeenCalledExactlyOnceWith('chief');
      expect(host.api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it.each(['disconnect', 'supersede', 'unmount'])(
    'releases a hung refresh immediately on %s without waiting for the IPC deadline',
    async (reason) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const host = setup();
      const status = installStatus(host);
      const { result, unmount } = renderHook(() => useBotShell());
      await act(() => vi.advanceTimersByTimeAsync(0));
      const mountedTimers = vi.getTimerCount();
      const late = Promise.withResolvers<BotSession[]>();
      host.api.listSessions.mockReturnValueOnce(late.promise);
      const settled = vi.fn();
      await act(async () => {
        void result.current.refresh({ silent: true }).then(settled);
      });
      expect(settled).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(mountedTimers + 1);
      await act(async () => {
        if (reason === 'unmount') unmount();
        else if (reason === 'disconnect') status.emit('starting');
        else await result.current.refresh({ silent: true });
      });
      expect(settled).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(reason === 'unmount' ? 0 : mountedTimers);
      await act(async () => late.resolve([session('obsolete', null)]));
      expect(host.api.activateSession).toHaveBeenCalledExactlyOnceWith('chief');
      expect(host.api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it('defers Bot selection, focus, approval and model reads until the fresh claim and history settle', async () => {
    const host = setup();
    const status = installStatus(host);
    const listApprovals = vi.fn(async () => []);
    const listModelOptions = vi.fn(async () => ({ profile: 'research-v2', providers: [] }));
    Object.assign(host.api, { listApprovals, listModelOptions });
    const { result } = await openChief();
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    act(() => result.current.selectProfile(null));
    listApprovals.mockClear();
    host.api.activateSession.mockClear();
    status.emit('restarting');
    status.emit('starting');
    await act(async () => {
      result.current.selectProfile('research-v2');
      result.current.setDrawerTab('settings');
      window.dispatchEvent(new Event('focus'));
      host.emit('approval.snapshot.changed', {}, 'research');
    });
    expect(host.api.listSessions).toHaveBeenCalledOnce();
    expect(host.api.activateSession).not.toHaveBeenCalled();
    expect(listApprovals).not.toHaveBeenCalled();
    expect(listModelOptions).not.toHaveBeenCalled();
    expect(result.current.activeSessionEpoch).toBeNull();
    expect(result.current.thread.messages[0]?.text).toBe('Earlier work');
    const catalog = Promise.withResolvers<BotSession[]>();
    const history = Promise.withResolvers<BotHistoryMessage[]>();
    host.api.listSessions.mockReturnValueOnce(catalog.promise);
    host.api.getHistory.mockReturnValueOnce(history.promise);
    status.emit('ready');
    status.emit('ready');
    await act(async () => result.current.retryConversation());
    expect(host.api.activateSession).not.toHaveBeenCalled();
    await act(async () => catalog.resolve(host.sessions));
    expect(host.api.activateSession).toHaveBeenCalledExactlyOnceWith('research');
    expect(listApprovals).not.toHaveBeenCalled();
    expect(listModelOptions).not.toHaveBeenCalled();
    expect(result.current.activeSessionEpoch).toBeNull();
    await act(async () => history.resolve(host.histories.research));
    expect(result.current.activeSessionEpoch).not.toBeNull();
    expect(listApprovals).toHaveBeenCalledExactlyOnceWith('research');
    expect(listModelOptions).toHaveBeenCalledExactlyOnceWith({
      profile: 'research-v2',
      sessionId: 'research',
    });
  });

  it('keeps a retained row read-only when the fresh catalog omits it and reclaims it once listed', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    const sessions = host.sessions;
    status.emit('restarting');
    host.sessions = [];
    await act(async () => status.emit('ready'));
    await act(async () => {
      result.current.retryConversation();
      expect(await result.current.sendPrompt('Only after reattachment')).toBe(false);
    });
    expect(result.current.thread.messages[0]?.text).toBe('Ready');
    expect(result.current.activeSessionEpoch).toBeNull();
    expect(host.api.activateSession).toHaveBeenCalledOnce();
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
    host.sessions = sessions;
    await act(async () => result.current.refresh({ silent: true }));
    expect(host.api.activateSession).toHaveBeenCalledTimes(2);
    expect(result.current.activeSessionEpoch).not.toBeNull();
  });

  it('ignores late approval snapshots from the old connection for an unopened Bot', async () => {
    const host = setup();
    const status = installStatus(host);
    const snapshot = Promise.withResolvers<unknown[]>();
    const listApprovals = vi.fn(async (id: string) => (id === 'research' ? snapshot.promise : []));
    Object.assign(host.api, { listApprovals });
    const { result } = await openChief();
    host.emit('approval.snapshot.changed', {}, 'research');
    expect(listApprovals).toHaveBeenCalledWith('research');
    status.emit('restarting');
    await act(async () => status.emit('ready'));
    await act(async () =>
      snapshot.resolve([
        {
          approvalId: 'expired',
          command: 'old action',
          choices: ['once', 'deny'],
          createdAt: 10,
          expiresAt: 9999999999,
          status: 'pending',
          toolName: 'terminal',
        },
      ])
    );
    expect(result.current.companion.interactiveBySession.research?.pendingApprovals ?? []).toEqual(
      []
    );
  });

  it('does not adopt a reused public ID after consecutive reconnects', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    host.sessions = [session('chief', 'writer')];
    for (let round = 0; round < 2; round++) {
      status.emit('restarting');
      await act(async () => status.emit('ready'));
    }
    expect(host.api.activateSession).toHaveBeenCalledOnce();
    expect(result.current.activeSessionEpoch).toBeNull();
    await act(async () => {
      expect(await result.current.sendPrompt('Private draft')).toBe(false);
    });
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
    act(() => result.current.selectProfile('writer'));
    expect(result.current.thread.messages).toEqual([]);
  });

  it('invalidates a pending reattachment when another catalog withdraws that identity', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    const claim = Promise.withResolvers<object>();
    host.api.activateSession.mockReturnValueOnce(claim.promise);
    status.emit('restarting');
    await act(async () => status.emit('ready'));
    expect(host.api.activateSession).toHaveBeenCalledTimes(2);
    host.sessions = [];
    await act(async () => result.current.refresh({ silent: true }));
    await act(async () => claim.resolve({}));
    expect(host.api.getHistory).toHaveBeenCalledOnce();
    expect(result.current.activeSessionEpoch).toBeNull();
    expect(result.current.thread.messages[0].text).toBe('Ready');
  });

  it('only resumes a startup-refused activation if it is still selected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const host = setup();
    const status = installStatus(host);
    host.api.activateSession.mockRejectedValueOnce(
      new Error('Oria Engine is not ready (starting)')
    );
    const { result } = renderHook(() => useBotShell());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.thread.error).toBeNull();
    expect(result.current.activeSessionEpoch).toBeNull();
    await act(async () => status.emit('ready'));
    expect(result.current.thread.messages[0]?.text).toBe('Ready');
    host.api.getHistory.mockRejectedValueOnce(new Error('Gateway socket is closed'));
    await act(async () => result.current.selectProfile('research-v2'));
    expect(result.current.thread.error).toBeNull();
    await act(async () => result.current.selectProfile(null));
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(host.api.getHistory.mock.calls).toEqual([['chief'], ['research']]);
    expect(result.current.thread.messages[0]?.text).toBe('Ready');
  });

  it('keeps a real authorization denial visible after reconnect without retrying it', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    host.api.activateSession.mockRejectedValueOnce(new Error('Access denied'));
    status.emit('restarting');
    await act(async () => status.emit('ready'));
    expect(result.current.thread.error).toBeTruthy();
    expect(host.api.activateSession).toHaveBeenCalledTimes(2);
    expect(result.current.activeSessionEpoch).toBeNull();
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('does not retry a refused write as a session reattachment', async () => {
    const host = setup();
    const { result } = await openChief();
    host.api.submitPrompt.mockRejectedValueOnce(new Error('permission_denied'));
    await act(async () => {
      expect(await result.current.sendPrompt('Only once')).toBe(false);
    });
    expect(result.current.thread.error).toBeTruthy();
    expect(host.api.submitPrompt).toHaveBeenCalledOnce();
    expect(host.api.activateSession).toHaveBeenCalledOnce();
  });

  it('recovers transient history reads once without exposing an unowned snapshot', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const host = setup();
    host.api.getHistory.mockRejectedValueOnce(
      new Error('Oria Engine WebSocket closed (code 1006)')
    );
    const { result } = renderHook(() => useBotShell());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.thread.error).toBeNull();
    expect(result.current.activeSessionEpoch).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(result.current.thread.messages[0]?.text).toBe('Ready');
    expect(host.api.getHistory).toHaveBeenCalledTimes(2);
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('retains Profile identities through transient catalog, routine and model read failures', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const host = setup();
    const status = installStatus(host);
    const transient = new Error('Gateway socket is closed');
    host.api.getProfileCatalog.mockRejectedValueOnce(transient);
    const listHubCronJobs = vi.fn(async () => []).mockRejectedValueOnce(transient);
    const listModelOptions = vi
      .fn(async () => ({ profile: null, providers: [] }))
      .mockRejectedValueOnce(transient);
    Object.assign(host.api, { listHubCronJobs, listModelOptions });
    const { result } = renderHook(() => useBotShell('en', 'settings'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(async () => status.emit('ready'));
    expect(result.current.allCards.find((card) => card.profile === 'writer')?.displayName).toBe(
      'Writer'
    );
    expect(result.current.info.errors).toEqual({});
    expect(result.current.modelState.error).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(result.current.info.routines).toEqual([]);
    expect(result.current.modelState.catalog?.profile).toBeNull();
    expect(listModelOptions).toHaveBeenCalledTimes(2);
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('reclaims only the visible session and keeps idle history readable during recovery', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    status.emit('ready');
    expect(host.api.listSessions).toHaveBeenCalledOnce();
    status.emit('restarting');
    expect(result.current.thread.error).toBeNull();
    const next = Promise.withResolvers<BotHistoryMessage[]>();
    host.api.getHistory.mockReturnValueOnce(next.promise);
    status.emit('starting');
    status.emit('ready');
    status.emit('ready');
    await waitFor(() => expect(host.api.getHistory).toHaveBeenCalledTimes(2));
    expect(result.current.thread.messages[0]?.text).toBe('Ready');
    expect(result.current.thread.loading).toBe(false);
    expect(host.api.activateSession.mock.calls).toEqual([['chief'], ['chief']]);
    host.emit('message.delta', { text: 'Live draft' });
    await act(async () => next.resolve([{ role: 'assistant', content: 'Old snapshot' }]));
    expect(result.current.thread).toMatchObject({
      running: true,
      draft: 'Live draft',
      error: null,
    });
    expect(result.current.thread.messages[0]?.text).toBe('Ready');
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('discards a disconnected claim even if it fails after the replacement succeeds', async () => {
    const host = setup();
    const status = installStatus(host);
    const stale = Promise.withResolvers<object>();
    host.api.activateSession.mockReturnValueOnce(stale.promise);
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(host.api.activateSession).toHaveBeenCalledOnce());
    status.emit('restarting');
    status.emit('ready');
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    await act(async () => stale.reject(new Error('session not found')));
    expect(result.current.activeSessionId).toBe('chief');
    expect(result.current.thread.error).toBeNull();
    expect(host.api.getHistory).toHaveBeenCalledOnce();
  });

  it('never reclaims a cached ID from a different Profile after reconnect', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    status.emit('restarting');
    host.sessions = [session('chief', 'writer')];
    await act(async () => {
      status.emit('ready');
    });
    expect(host.api.listSessions).toHaveBeenCalledTimes(2);
    expect(host.api.activateSession).toHaveBeenCalledOnce();
    expect(host.api.getHistory).toHaveBeenCalledOnce();
    expect(result.current.selectedProfile).toBeNull();
    await act(async () => {
      expect(await result.current.sendPrompt('Private draft')).toBe(false);
    });
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
  });

  it('does not overwrite a real turn error or replay a write on reconnect', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    host.api.submitPrompt.mockRejectedValueOnce(new Error('Provider rejected this request'));
    await act(async () => {
      await result.current.sendPrompt('Only once');
    });
    const error = result.current.thread.error;
    expect(error).toBeTruthy();
    status.emit('restarting');
    status.emit('ready');
    await waitFor(() => expect(host.api.getHistory).toHaveBeenCalledTimes(2));
    expect(result.current.thread.error).toBe(error);
    expect(host.api.submitPrompt).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    'replaces a disconnected partial with one durable answer (uid=%s)',
    async (uid) => {
      const host = setup();
      const status = installStatus(host);
      const { result } = await openChief();
      await act(async () => {
        await result.current.sendPrompt('Question');
      });
      host.emit('message.delta', { text: 'hel', ...(uid ? { message_uid: 'reply' } : {}) });
      status.emit('restarting');
      // A reconnect is not a terminal failure: keep the partial, request no
      // user action, and never replay the prompt. Only history may settle it.
      expect(result.current.thread.error).toBeNull();
      expect(result.current.thread.interruptedTurn).toMatchObject({ reconnecting: true });
      expect(result.current.thread.messages.at(-1)?.text).toBe('hel');
      host.histories.chief.push(
        { role: 'user', content: 'Question', rowId: 2 },
        {
          role: 'assistant',
          content: uid ? 'Rewritten' : 'hello',
          rowId: 3,
          ...(uid ? { messageUid: 'reply' } : {}),
        }
      );
      status.emit('ready');
      await waitFor(() => expect(result.current.thread.historyRevision).toBe(2));
      expect(result.current.thread.messages.map((m) => m.text)).toEqual([
        'Ready',
        'Question',
        uid ? 'Rewritten' : 'hello',
      ]);
      expect(result.current.thread.error).toBeNull();
      expect(host.api.submitPrompt).toHaveBeenCalledOnce();
    }
  );

  it.each<['crashed' | 'stopped', boolean]>([
    ['crashed', false],
    ['crashed', true],
    ['stopped', false],
    ['stopped', true],
  ])(
    'reports the preserved partial when the runtime ends with %s (detached=%s)',
    async (state, detached) => {
      const host = setup();
      const status = installStatus(host);
      const first = await openChief();
      await act(async () => {
        await first.result.current.sendPrompt('Question');
      });
      host.emit('message.delta', { text: 'hel' });
      if (detached) first.unmount();
      status.emit(state);
      const { result } = detached ? await openChief() : first;
      expect(result.current.thread.error).toBeTruthy();
      expect(result.current.thread.interruptedTurn).toMatchObject({
        notice: expect.any(String),
      });
      expect(result.current.thread.interruptedTurn).not.toMatchObject({ reconnecting: true });
      expect(result.current.thread.messages.at(-1)?.text).toBe('hel');
      expect(host.api.submitPrompt).toHaveBeenCalledOnce();
    }
  );

  it('keeps the disconnected tail through lagging reads and never matches an earlier identical question', async () => {
    const host = setup();
    const status = installStatus(host);
    host.histories.chief.push(
      { role: 'user', content: 'Question', rowId: 2 },
      { role: 'assistant', content: 'hello again', rowId: 3 }
    );
    const { result } = await openChief();
    await act(async () => {
      await result.current.sendPrompt('Question');
    });
    host.emit('message.delta', { text: 'hel' });
    status.emit('restarting');
    const notice = result.current.thread.error;
    host.api.getHistory.mockResolvedValueOnce([]);
    status.emit('ready');
    await waitFor(() => expect(result.current.thread.historyRevision).toBe(2));
    expect(result.current.thread.messages.at(-1)?.text).toBe('hel');
    status.emit('restarting');
    status.emit('ready');
    await waitFor(() => expect(result.current.thread.historyRevision).toBe(3));
    expect(result.current.thread.messages.slice(-2).map((m) => m.text)).toEqual([
      'Question',
      'hel',
    ]);
    expect(result.current.thread.error).toBe(notice);
    host.histories.chief.push(
      { role: 'user', content: 'Question', rowId: 4 },
      { role: 'assistant', content: 'hello finally', rowId: 5 }
    );
    status.emit('restarting');
    status.emit('ready');
    await waitFor(() => expect(result.current.thread.historyRevision).toBe(4));
    expect(result.current.thread.messages.map((m) => m.text)).toEqual([
      'Ready',
      'Question',
      'hello again',
      'Question',
      'hello finally',
    ]);
    expect(result.current.thread.error).toBeNull();
    expect(host.api.submitPrompt).toHaveBeenCalledOnce();
  });

  it('never replaces a newer provider error when the disconnected answer arrives', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    host.emit('message.delta', { text: 'hel' });
    status.emit('restarting');
    const notice = result.current.thread.error;
    const next = Promise.withResolvers<BotHistoryMessage[]>();
    host.api.getHistory.mockReturnValueOnce(next.promise);
    status.emit('ready');
    await waitFor(() => expect(host.api.getHistory).toHaveBeenCalledTimes(2));
    host.emit('turn.error', { message: 'Provider refused this request' });
    const error = result.current.thread.error;
    expect(error).toBeTruthy();
    expect(error).not.toBe(notice);
    await act(async () =>
      next.resolve([...host.histories.chief, { role: 'assistant', content: 'hello', rowId: 2 }])
    );
    expect(result.current.thread.messages.map((m) => m.text)).toEqual(['Ready', 'hello']);
    expect(result.current.thread.error).toBe(error);
  });

  it.each([false, true])(
    'keeps the complete response if history is still behind (turn id=%s)',
    async (withTurn) => {
      const host = setup();
      const status = installStatus(host);
      const { result } = await openChief();
      const turn = withTurn ? { turn_id: 'mine' } : {};
      host.emit('message.delta', { ...turn, text: 'hel' });
      status.emit('restarting');
      status.emit('ready');
      await waitFor(() => expect(result.current.thread.historyRevision).toBe(2));
      host.emit('message.complete', { ...turn, text: 'hello' });
      await act(async () => {});
      expect(result.current.thread.messages.map((m) => m.text)).toEqual(['Ready', 'hello']);
      expect(result.current.thread.error).toBeNull();
      expect(result.current.thread.running).toBe(false);
      expect(host.api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it.each([true, false])(
    'prefers the newer activation state over a stale catalog (running=%s)',
    async (running) => {
      const host = setup();
      const status = installStatus(host);
      const { result } = await openChief();
      host.emit('message.delta', { text: 'hel' });
      status.emit('restarting');
      host.sessions[0] = { ...host.sessions[0], running: !running };
      host.api.activateSession.mockResolvedValueOnce({ running });
      if (!running) host.histories.chief.push({ role: 'assistant', content: 'hello', rowId: 2 });
      status.emit('ready');
      await waitFor(() => expect(result.current.thread.historyRevision).toBe(2));
      expect(result.current.thread.running).toBe(running);
      expect(result.current.thread.error).toBeNull();
      expect(result.current.thread.messages.at(-1)?.text).toBe(running ? 'hel' : 'hello');
      expect(host.api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it('does not override live activity with a delayed activation state', async () => {
    const host = setup();
    const status = installStatus(host);
    const { result } = await openChief();
    status.emit('restarting');
    const claim = Promise.withResolvers<{ running: boolean }>();
    host.api.activateSession.mockReturnValueOnce(claim.promise);
    status.emit('ready');
    await waitFor(() => expect(host.api.activateSession).toHaveBeenCalledTimes(2));
    host.emit('message.delta', { text: 'Fresh' });
    await act(async () => claim.resolve({ running: false }));
    expect(result.current.thread).toMatchObject({ draft: 'Fresh', running: true, error: null });
  });

  it('retains an unconfirmed answer while detached and ignores another turn with the same prefix', async () => {
    const host = setup();
    const status = installStatus(host);
    const first = await openChief();
    host.emit('message.delta', { turn_id: 'mine', text: 'hel' });
    first.unmount();
    status.emit('restarting');
    host.histories.chief.push({
      role: 'assistant',
      content: 'hello other',
      rowId: 2,
      turnId: 'other',
    });
    const { result } = await openChief();
    expect(result.current.thread.messages.map((m) => m.text)).toEqual([
      'Ready',
      'hello other',
      'hel',
    ]);
    // The detached partial stays pending across the reconnect instead of
    // being reported as a failure before the replacement host can answer.
    expect(result.current.thread.error).toBeNull();
    expect(result.current.thread.interruptedTurn).toMatchObject({ reconnecting: true });
    host.histories.chief.push({
      role: 'assistant',
      content: 'hello mine',
      rowId: 3,
      turnId: 'mine',
    });
    status.emit('restarting');
    status.emit('ready');
    await waitFor(() => expect(result.current.thread.historyRevision).toBe(2));
    expect(result.current.thread.messages.map((m) => m.text)).toEqual([
      'Ready',
      'hello other',
      'hello mine',
    ]);
    expect(result.current.thread.error).toBeNull();
    expect(host.api.submitPrompt).not.toHaveBeenCalled();
  });

  it.each([null, 'writer'])(
    'resolves a compressed canonical DM by its tip without adopting ordinary children (%s)',
    (profile) => {
      const compressed = Object.assign(session('public-tip', profile, 'Renamed canonical chat'), {
        storedSessionId: 'canonical-tip',
        parentSessionId: 'canonical-root',
        canonicalSessionId: 'canonical-root',
        canonicalSessionResolvedId: 'canonical-tip',
      });
      const competing = Object.assign(session('ordinary-chat', profile), {
        canonicalSessionId: 'canonical-root',
        canonicalSessionResolvedId: 'canonical-tip',
      });
      expect(selectBotThread([competing, compressed], profile)?.sessionId).toBe('public-tip');
      expect(
        selectBotThread(
          [{ ...session('ordinary-child', profile), parentSessionId: 'root' }],
          profile
        )
      ).toBeNull();
    }
  );

  it('reuses a renamed canonical DM ahead of newer Bot Chat titles', async () => {
    const host = setup();
    host.sessions = [
      Object.assign(session('chief', null, 'Renamed team chat'), { canonicalSessionId: 'chief' }),
      Object.assign(session('duplicate', null), { canonicalSessionId: 'chief' }),
    ];
    host.sessions[1].updatedAt = '2026-11-29T00:00:00Z';
    const { result } = await openChief();
    expect(result.current.activeSessionId).toBe('chief');
    host.emit('session.title', { title: 'Another name' });
    await act(async () => result.current.refresh());
    expect(result.current.activeSessionId).toBe('chief');
    await act(async () => result.current.sendPrompt('Continue here'));
    expect(host.api.createSession).not.toHaveBeenCalled();
    expect(host.api.submitPrompt.mock.calls[0][0].sessionId).toBe('chief');
  });

  it('hides typed and legacy background callback history while preserving ordinary messages', () => {
    const hidden = [
      'hidden',
      'internal_notification',
      'internal',
      'callback',
      'async_callback',
      'async_delegation_complete',
      'process_complete',
    ].map((display_kind) =>
      Object.assign({ role: 'user' as const, content: 'Opaque callback' }, { display_kind })
    );
    expect(
      projectBotHistory([
        ...hidden,
        Object.assign(
          { role: 'user' as const, content: 'Camel callback' },
          { displayKind: 'callback' }
        ),
        { role: 'user', content: '[IMPORTANT: Background process task-1 completed]\nRaw receipt' },
        { role: 'user', content: 'Explain [IMPORTANT: Background process notifications' },
        { role: 'assistant', content: 'Visible reply' },
      ]).map((message) => message.text)
    ).toEqual(['Explain [IMPORTANT: Background process notifications', 'Visible reply']);
  });

  it('hydrates running Bots across profiles and clears backend running on refresh', async () => {
    const host = setup();
    host.sessions = host.sessions.map((entry) => Object.assign(entry, { running: true }));
    const { result } = await openChief();
    expect(result.current.running).toBe(true);
    expect(result.current.allCards.find((card) => card.profile === 'research-v2')?.running).toBe(
      true
    );
    host.sessions = host.sessions.map((entry) => Object.assign({}, entry, { running: false }));
    await act(async () => result.current.refresh({ silent: true }));
    expect(result.current.running).toBe(false);
    expect(result.current.allCards.find((card) => card.profile === 'research-v2')?.running).toBe(
      false
    );
  });

  it('does not let an older session-list snapshot erase a live running event', async () => {
    const host = setup();
    const { result } = await openChief();
    let finish!: (value: BotSession[]) => void;
    host.api.listSessions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    let refreshing!: Promise<void>;
    act(() => {
      refreshing = result.current.refresh({ silent: true });
    });
    host.emit('message.start', {});
    await act(async () => {
      finish(host.sessions.map((entry) => Object.assign({}, entry, { running: false })));
      await refreshing;
    });
    expect(result.current.running).toBe(true);
  });

  it('hydrates a running snapshot when only history loading changed during refresh', async () => {
    const host = setup();
    const { result } = await openChief();
    let finish!: (value: BotSession[]) => void;
    host.api.listSessions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    let refreshing!: Promise<void>;
    act(() => {
      refreshing = result.current.refresh({ silent: true });
    });
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    await act(async () => {
      finish(
        host.sessions.map((entry) =>
          Object.assign({}, entry, { running: entry.profile === 'research-v2' })
        )
      );
      await refreshing;
    });
    expect(result.current.activeSessionId).toBe('research');
    expect(result.current.running).toBe(true);
  });

  it('fails in-flight delegation cards and clears target activity on runtime exit', async () => {
    const host = setup();
    const { result } = await openChief();
    host.emit('tool.start', {
      tool_id: 'queued-dm',
      name: 'message_agent',
      args: { target: 'writer' },
    });
    host.emit('tool.complete', {
      tool_id: 'queued-dm',
      name: 'message_agent',
      result: { status: 'queued', process_id: 'writer-process' },
    });
    expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(true);
    host.emit('host.runtime-exit', {}, undefined);
    expect(result.current.taskRecoveries).toMatchObject([
      { status: 'failed', result: expect.any(String) },
    ]);
    expect(result.current.allCards.every((card) => !card.running)).toBe(true);
    const first = result.current.taskRecoveries;
    host.emit('host.runtime-exit', {}, undefined);
    expect(result.current.taskRecoveries).toEqual(first);
    await act(async () => {});
  });

  it('clears delegation activity when the runtime exits while Bots is unmounted', async () => {
    const host = setup();
    const first = await openChief();
    host.emit('tool.start', {
      tool_id: 'detached-dm',
      name: 'message_agent',
      args: { target: 'writer' },
    });
    await act(async () => {});
    first.unmount();
    host.emit('host.runtime-exit', {});
    const { result } = await openChief();
    expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(false);
    expect(result.current.taskRecoveries).toMatchObject([{ status: 'failed' }]);
  });

  it('handles exit from a separate runtime stream', async () => {
    const host = setup();
    let runtimeEvent!: (event: BotHostEvent) => void;
    Object.assign(window.electronAPI, {
      oriaCoreRuntime: {
        onEvent: (listener: (event: BotHostEvent) => void) => {
          runtimeEvent = listener;
          return () => {};
        },
      },
    });
    const { result } = await openChief();
    act(() =>
      runtimeEvent({
        type: 'tool.start',
        session_id: 'chief',
        payload: { tool_id: 'separate-dm', name: 'message_agent', args: { target: 'writer' } },
        ownerId: 1,
        receivedAt: Date.now(),
      })
    );
    expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(true);
    act(() =>
      runtimeEvent({ type: 'host.runtime-exit', payload: {}, ownerId: 1, receivedAt: Date.now() })
    );
    expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(false);
    expect(host.api.onEvent).toHaveBeenCalled();
    await act(async () => {});
  });

  it.each([false, true])(
    'keeps delegated work pending through a reconnect status after the parent turn ended (detached=%s)',
    async (detached) => {
      const host = setup();
      let statusEvent!: (status: { state: 'restarting' | 'crashed' | 'stopped' }) => void;
      const unsubscribe = vi.fn();
      Object.assign(host.api, {
        onStatus: (listener: typeof statusEvent) => {
          statusEvent = listener;
          return unsubscribe;
        },
      });
      const first = await openChief();
      host.emit('tool.start', {
        tool_id: 'status-dm',
        name: 'message_agent',
        args: { target: 'writer' },
      });
      host.emit('tool.complete', {
        tool_id: 'status-dm',
        name: 'message_agent',
        result: { status: 'queued', process_id: 'writer-process' },
      });
      host.emit('message.complete', { text: 'Delegated' });
      await act(async () => {});
      if (detached) first.unmount();
      expect(statusEvent).toBeTypeOf('function');
      act(() => statusEvent({ state: 'restarting' }));
      const { result } = detached ? await openChief() : first;
      // A reconnect revokes leases but does not prove the delegated worker
      // exited. Keep the task and its target pending, and resend nothing.
      expect(result.current.taskRecoveries).toMatchObject([{ status: 'dispatched' }]);
      expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(true);
      expect(host.api.submitPrompt).not.toHaveBeenCalled();
      await act(async () => {});
    }
  );

  it.each<['crashed' | 'stopped', boolean]>([
    ['crashed', false],
    ['crashed', true],
    ['stopped', false],
    ['stopped', true],
  ])(
    'settles delegated work on a terminal %s runtime status after the parent turn ended (detached=%s)',
    async (state, detached) => {
      const host = setup();
      let statusEvent!: (status: { state: 'restarting' | 'crashed' | 'stopped' }) => void;
      const unsubscribe = vi.fn();
      Object.assign(host.api, {
        onStatus: (listener: typeof statusEvent) => {
          statusEvent = listener;
          return unsubscribe;
        },
      });
      const first = await openChief();
      host.emit('tool.start', {
        tool_id: 'status-dm',
        name: 'message_agent',
        args: { target: 'writer' },
      });
      host.emit('tool.complete', {
        tool_id: 'status-dm',
        name: 'message_agent',
        result: { status: 'queued', process_id: 'writer-process' },
      });
      host.emit('message.complete', { text: 'Delegated' });
      await act(async () => {});
      if (detached) first.unmount();
      expect(statusEvent).toBeTypeOf('function');
      act(() => statusEvent({ state }));
      const { result } = detached ? await openChief() : first;
      expect(result.current.taskRecoveries).toMatchObject([
        { status: 'failed', result: expect.any(String) },
      ]);
      expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(
        false
      );
      expect(host.api.submitPrompt).not.toHaveBeenCalled();
      await act(async () => {});
    }
  );

  it('retries failed summaries and invalidates successful summaries after a completed turn', async () => {
    const host = setup([profiles[0]]);
    const memory = vi
      .fn()
      .mockRejectedValueOnce(new Error('Temporary memory error'))
      .mockResolvedValue({ total: 2 });
    const routines = vi
      .fn()
      .mockRejectedValueOnce(new Error('Temporary routines error'))
      .mockResolvedValue([{ id: 'routine', name: 'Refreshed' }]);
    Object.assign(host.api, { getHubMemoryStatus: memory, listHubCronJobs: routines });
    const { result } = await openChief();
    await waitFor(() => expect(result.current.info.errors.memory).toBe('Temporary memory error'));
    await act(async () => result.current.refresh());
    await waitFor(() => expect(result.current.info.errors).toEqual({}));
    expect(result.current.info.memory).toEqual({ total: 2 });
    expect(result.current.info.routines?.[0]?.name).toBe('Refreshed');
    memory.mockResolvedValue({ total: 3 });
    routines.mockResolvedValue([{ id: 'routine', name: 'After turn' }]);
    host.emit('message.complete', { text: 'Done' });
    await waitFor(() => expect(result.current.info.memory).toEqual({ total: 3 }));
    expect(result.current.info.routines?.[0]?.name).toBe('After turn');
  });

  it('ignores an older summary response after turn completion invalidates it', async () => {
    const host = setup([profiles[0]]);
    let finish!: (value: unknown) => void;
    const memory = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValue({ total: 4 });
    Object.assign(host.api, { getHubMemoryStatus: memory });
    const { result } = await openChief();
    expect(result.current.info.loading).toBe(true);
    host.emit('turn.completed', {});
    await waitFor(() => expect(result.current.info.memory).toEqual({ total: 4 }));
    await act(async () => finish({ total: 1 }));
    expect(result.current.info.memory).toEqual({ total: 4 });
  });
});

describe('Chief Bot delegation routing', () => {
  it('sends named Bot identities and routing guidance while preserving live and hydrated user text', async () => {
    const host = setup();
    saveBotAppearance('research-v2', { displayName: 'Source Scout' });
    const { result } = await openChief();
    await act(async () => {
      expect(await result.current.sendPrompt('Research this topic')).toBe(true);
    });
    const submitted = host.api.submitPrompt.mock.calls[0][0];
    expect(submitted.sessionId).toBe('chief');
    expect(submitted.text).toContain('Source Scout');
    expect(submitted.text).toContain('research-v2');
    expect(submitted.text).toContain('Find primary sources');
    expect(submitted.text).toContain('message_agent');
    expect(submitted.text).toContain('canonical slug');
    expect(submitted.text).toContain('structured result');
    expect(submitted.text).toContain('delegate_task');
    expect(submitted.text).toContain('synchronous');
    expect(submitted.text).toContain('consolidated summary');
    expect(submitted.text).toContain("You are the team's Chief");
    expect(submitted.text).toContain('NEVER mention internal tool names');
    expect(submitted.text).toContain('tool_search');
    expect(submitted.text).toContain('skill_view');
    expect(submitted.text).toContain('routing rules');
    expect(submitted.text).toContain('skill-loading steps');
    expect(submitted.text).toContain('naturally in character');
    expect(submitted.text).not.toContain('Council');
    expect(result.current.thread.messages.at(-1)?.text).toBe('Research this topic');
    expect(projectBotHistory([{ role: 'user', content: submitted.text }])[0]?.text).toBe(
      'Research this topic'
    );
    // Native attachment expansion happens after submitPrompt's text is prepared.
    expect(
      projectBotHistory([
        {
          role: 'user',
          content: `${submitted.text}\n\nUser-provided attachment contents:\nEvidence`,
        },
      ])[0]?.text
    ).toBe('Research this topic\n\nUser-provided attachment contents:\nEvidence');
  });

  it('creates and reuses a canonical Bot Chat without adopting a Default workbench conversation', async () => {
    const host = setup();
    host.sessions = [session('workbench', null, '测试会话')];
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.selectProfile(null));
    expect(result.current.selectedProfile).toBeNull();
    expect(result.current.activeSessionId).toBeNull();
    expect(host.api.activateSession).not.toHaveBeenCalled();
    await act(async () => {
      expect(await result.current.sendPrompt('Coordinate the team')).toBe(true);
    });
    expect(host.api.createSession).toHaveBeenCalledExactlyOnceWith({
      workspaceKind: 'projectless',
      title: 'Bot Chat',
    });
    expect(host.api.submitPrompt.mock.calls[0][0].sessionId).toBe('created-dm');
    expect(host.sessions[0].title).toBe('测试会话');
    host.emit('message.complete', { text: 'Ready to coordinate' }, 'created-dm');
    await act(async () => result.current.refresh());
    expect(result.current.activeSessionId).toBe('created-dm');
    await act(async () => {
      expect(await result.current.sendPrompt('Continue')).toBe(true);
    });
    expect(host.api.createSession).toHaveBeenCalledTimes(1);
  });

  it('titles newly created named Bot DMs Bot Chat', async () => {
    const host = setup();
    const { result } = await openChief();
    act(() => result.current.selectProfile('writer'));
    await act(async () => {
      expect(await result.current.sendPrompt('Draft the report')).toBe(true);
    });
    expect(host.api.createSession).toHaveBeenCalledExactlyOnceWith({
      workspaceKind: 'projectless',
      profile: 'writer',
      title: 'Bot Chat',
    });
  });

  it('routes a named Bot prompt to a new DM when only child and worker sessions exist', async () => {
    const host = setup();
    host.sessions.push(
      { ...session('branch', 'writer'), parentSessionId: 'writer-root' },
      { ...session('worker', 'writer'), source: 'tool' }
    );
    const { result } = await openChief();
    act(() => result.current.selectProfile('writer'));
    expect(result.current.activeSessionId).toBeNull();
    expect(host.api.activateSession).not.toHaveBeenCalledWith('branch');
    expect(host.api.activateSession).not.toHaveBeenCalledWith('worker');

    await act(async () => {
      expect(await result.current.sendPrompt('Draft the report')).toBe(true);
    });
    expect(host.api.createSession).toHaveBeenCalledExactlyOnceWith({
      workspaceKind: 'projectless',
      profile: 'writer',
      title: 'Bot Chat',
    });
    expect(host.api.submitPrompt).toHaveBeenCalledExactlyOnceWith({
      submissionId: expect.any(String),
      sessionId: 'created-dm',
      text: botShellPromptWithContext('Draft the report', 'writer', true, []),
    });
  });

  it('does not inject a roster into a named Bot DM', async () => {
    const host = setup();
    const { result } = await openChief();
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() =>
      expect(result.current.activeSessionId === 'research' && result.current.thread.loaded).toBe(
        true
      )
    );
    await act(async () => {
      await result.current.sendPrompt('Review sources');
    });
    const submitted = host.api.submitPrompt.mock.calls[0][0].text;
    expect(submitted).toBe(botShellPromptWithContext('Review sources', 'research-v2', true, []));
    expect(submitted).not.toContain('"bots":');
  });

  it('includes desktop context without a roster when no named direct Bots exist', async () => {
    const host = setup([profiles[0], profiles[3]]);
    const { result } = await openChief();
    await act(async () => {
      await result.current.sendPrompt('Hello');
    });
    const prompt = host.api.submitPrompt.mock.calls[0][0].text;
    const match =
      /^Hello\n\n<oria-bot-delegation-context>\n(.+)\n<\/oria-bot-delegation-context>$/.exec(
        prompt
      );
    expect(match).not.toBeNull();
    expect(JSON.parse(match![1])).toEqual({
      version: 1,
      guidance: expect.arrayContaining([expect.stringContaining('Communicate naturally')]),
      memoryStarmap: expect.stringContaining('Settings → Memory & context'),
    });
  });

  it('keeps group prompts and slash commands on their existing submission path', async () => {
    const host = setup();
    host.sessions.push({ ...session('group-dm', null), isGroup: true });
    const { result } = await openChief();
    act(() =>
      result.current.selectBot(
        result.current.allCards.find((card) => card.sessionId === 'group-dm')!
      )
    );
    await waitFor(() =>
      expect(result.current.activeSessionId === 'group-dm' && result.current.thread.loaded).toBe(
        true
      )
    );
    await act(async () => {
      await result.current.sendPrompt('Group discussion');
    });
    expect(host.api.submitPrompt.mock.calls[0][0].text).toBe('Group discussion');
    act(() => result.current.selectProfile(null));
    await waitFor(() =>
      expect(result.current.activeSessionId === 'chief' && result.current.thread.loaded).toBe(true)
    );
    await act(async () => {
      await result.current.sendPrompt('/ponytail lite');
    });
    expect(host.api.submitPrompt.mock.calls[1][0].text).toBe('/ponytail lite');
  });

  it('keeps ordinary user text that resembles a context marker intact', () => {
    const text = 'Explain <oria-bot-delegation-context>\nnot JSON\n</oria-bot-delegation-context>';
    expect(projectBotHistory([{ role: 'user', content: text }])[0]?.text).toBe(text);
  });
});

describe('Bot live runtime across mode switches', () => {
  it('keeps receiving draft, tool and terminal events while Bots is unmounted', async () => {
    const host = setup();
    const first = await openChief();
    host.emit('message.start', {});
    host.emit('message.delta', { text: 'Before switching' });
    host.emit('tool.start', { tool_id: 'old-tool', name: 'terminal' });
    first.unmount();
    host.emit('tool.complete', { tool_id: 'old-tool' });
    host.emit('tool.progress', { tool_id: 'old-tool' });
    host.emit('tool.start', { tool_id: 'new-tool', name: 'delegate_task' });
    host.emit('message.delta', { text: ' and still streaming' });
    host.emit('message.start', {}, 'research');
    host.emit('message.delta', { text: 'Researching while away' }, 'research');
    host.emit('tool.start', { tool_id: 'research-tool', name: 'web_search' }, 'research');

    const second = await openChief();
    expect(second.result.current.thread).toMatchObject({
      running: true,
      draft: 'Before switching and still streaming',
      activeToolIds: ['new-tool'],
      activeToolLabel: 'collaborating',
    });
    expect(
      second.result.current.allCards.find((card) => card.profile === 'research-v2')
    ).toMatchObject({
      running: true,
      motionState: 'executing',
    });
    second.unmount();
    host.emit('message.complete', { text: 'Chief finished while away' });
    host.emit('message.complete', { text: 'Research finished while away' }, 'research');

    const { result } = await openChief();
    expect(host.listenerCount()).toBe(1);
    expect(result.current.thread).toMatchObject({ running: false, draft: '', activeToolIds: [] });
    expect(result.current.thread.activeToolLabel).toBeUndefined();
    expect(result.current.motionState).toBe('idle');
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(result.current.thread).toMatchObject({ running: false, draft: '', activeToolIds: [] });
    expect(result.current.thread.activeToolLabel).toBeUndefined();
    expect(result.current.motionState).toBe('idle');
  });

  it('preserves interactive events from a separate runtime stream without accumulating subscriptions', async () => {
    const host = setup();
    const listeners = new Set<(event: BotHostEvent) => void>();
    const runtime = {
      onEvent: (listener: (event: BotHostEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { oriaCore: host.api, oriaCoreRuntime: runtime },
    });
    const emitRuntime = (type: string, payload: unknown) => {
      act(() => {
        listeners.forEach((listener) =>
          listener({ type, payload, session_id: 'chief', ownerId: 1, receivedAt: Date.now() })
        );
      });
    };
    const first = await openChief();
    const start = {
      tool_id: 'split-stream-task',
      name: 'message_agent',
      args: { target: 'writer', message: 'Write the report' },
    };
    host.emit('tool.start', start);
    emitRuntime('tool.start', start);
    first.unmount();
    host.emit('tool.complete', { tool_id: start.tool_id });
    emitRuntime('tool.complete', {
      tool_id: start.tool_id,
      name: start.name,
      result: { status: 'queued', process_id: 'split-stream-process' },
    });
    host.emit('message.complete', { text: 'Writer is working.' });
    emitRuntime('approval.request', { approval_id: 'split-stream-approval' });

    const second = await openChief();
    expect(second.result.current.thread).toMatchObject({ running: false, activeToolIds: [] });
    expect(second.result.current.taskRecoveries).toHaveLength(1);
    expect(second.result.current.pendingApprovals).toMatchObject([{ id: 'split-stream-approval' }]);
    expect(second.result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(
      true
    );
    expect(host.listenerCount()).toBe(1);
    expect(listeners.size).toBe(1);
    second.unmount();
    emitRuntime('background.complete', { task_id: 'split-stream-process', text: 'Report ready' });
    emitRuntime('approval.resolved', { approval_id: 'split-stream-approval' });

    const third = await openChief();
    expect(third.result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(
      false
    );
    expect(third.result.current.pendingApprovals).toEqual([]);
    expect(host.listenerCount()).toBe(1);
    expect(listeners.size).toBe(1);
    third.unmount();
    resetBotRuntimePersistence();
    expect(host.listenerCount()).toBe(0);
    expect(listeners.size).toBe(0);
  });

  it('settles native process notifications and approvals received while Bots is unmounted', async () => {
    const host = setup();
    const first = await openChief();
    host.emit('tool.start', {
      tool_id: 'offscreen-dm',
      name: 'message_agent',
      args: { target: 'writer', message: 'Draft the report' },
    });
    host.emit('tool.complete', {
      tool_id: 'offscreen-dm',
      name: 'message_agent',
      result: { status: 'queued', process_id: 'offscreen-process' },
    });
    host.emit('message.complete', { text: 'Writer is working.' });
    host.emit('approval.request', { approval_id: 'offscreen-approval', tool_name: 'terminal' });
    await act(async () => {});
    first.unmount();
    host.emit('approval.resolved', { approval_id: 'offscreen-approval' });
    host.emit('message.start', {
      display_kind: 'process_complete',
      display_text: 'Background Process Finished',
      text: '[IMPORTANT: Background process offscreen-process exited (exit code 0).\nCommand: python bot_mode_dm.py\nOutput:\n{"status":"settled","reply":"Report ready"}]',
    });
    host.emit('message.complete', { text: 'Report ready' });

    const { result } = await openChief();
    expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(false);
    expect(result.current.taskRecoveries).toMatchObject([{ status: 'recovered' }]);
    expect(result.current.pendingApprovals).toEqual([]);
    expect(result.current.motionState).toBe('idle');
  });

  it('restores every working Bot, streamed drafts and tool labels after unmount and remount', async () => {
    const host = setup();
    const first = await openChief();
    host.emit('message.start', {});
    host.emit('message.delta', { text: 'Chief draft' });
    host.emit('tool.start', {
      tool_id: 'chief-dm',
      name: 'message_agent',
      args: { target: 'writer', message: 'Draft findings' },
    });
    host.emit('tool.start', { tool_id: 'chief-shell', name: 'terminal' });
    host.emit('message.start', {}, 'research');
    host.emit('message.delta', { text: 'Research draft' }, 'research');
    host.emit('tool.start', { tool_id: 'research-tool', name: 'web_search' }, 'research');
    expect(first.result.current.motionState).toBe('executing');
    first.unmount();

    const { result } = await openChief();
    expect(result.current.thread).toMatchObject({
      running: true,
      draft: 'Chief draft',
      activeToolIds: ['chief-dm', 'chief-shell'],
      activeToolLabel: 'collaborating',
    });
    for (const profile of [null, 'research-v2'])
      expect(result.current.allCards.find((card) => card.profile === profile)).toMatchObject({
        running: true,
        motionState: 'executing',
      });
    expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(true);
    host.emit('tool.complete', { tool_id: 'chief-dm' });
    expect(result.current.thread.activeToolIds).toEqual(['chief-shell']);
    expect(result.current.thread.activeToolLabel).toBe('working');
    host.emit('tool.complete', { tool_id: 'chief-shell' });
    expect(result.current.thread.activeToolIds).toEqual([]);
    expect(result.current.thread.activeToolLabel).toBeUndefined();
    expect(result.current.motionState).toBe('thinking');

    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(result.current.thread).toMatchObject({
      running: true,
      draft: 'Research draft',
      activeToolIds: ['research-tool'],
      activeToolLabel: 'working',
    });
    host.emit('message.complete', { text: 'Research complete' }, 'research');
    expect(result.current.thread).toMatchObject({ running: false, activeToolIds: [], draft: '' });
    expect(result.current.thread.activeToolLabel).toBeUndefined();
    expect(result.current.motionState).toBe('idle');
    await act(async () => {});
  });

  it('retains acknowledged delegations and pending approvals until they settle after remount', async () => {
    const host = setup();
    const first = await openChief();
    host.emit('tool.start', {
      tool_id: 'named-task',
      name: 'message_agent',
      args: { target: 'writer', message: 'Draft findings' },
    });
    host.emit('tool.complete', {
      tool_id: 'named-task',
      name: 'message_agent',
      result: { status: 'queued', process_id: 'writer-process' },
    });
    host.emit('message.complete', { text: 'Writer is preparing the report.' });
    host.emit('approval.request', {
      approval_id: 'pending-approval',
      tool_name: 'terminal',
      description: 'Run the verification',
    });
    await act(async () => {});
    first.unmount();

    const { result } = await openChief();
    expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(true);
    expect(result.current.taskRecoveries).toHaveLength(1);
    expect(result.current.pendingApprovals).toMatchObject([{ id: 'pending-approval' }]);
    expect(result.current.motionState).toBe('awaiting-approval');
    host.emit('background.complete', { task_id: 'writer-process', text: 'Report ready' });
    host.emit('approval.resolved', { approval_id: 'pending-approval' });
    expect(result.current.allCards.find((card) => card.profile === 'writer')?.running).toBe(false);
    expect(result.current.pendingApprovals).toEqual([]);
    expect(result.current.motionState).toBe('idle');
    await act(async () => {});
  });
});

describe('delegated Bot visibility and completion history', () => {
  it('marks the target active/unread, correlates a process completion, and reloads a cached DM on open', async () => {
    const host = setup();
    const { result } = await openChief();
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() => expect(result.current.thread.messages[0]?.text).toBe('Earlier work'));
    act(() => result.current.selectProfile(null));
    host.emit('tool.start', {
      tool_id: 'dm-tool',
      name: 'message_agent',
      args: { target: 'research-v2', message: 'Find evidence' },
    });
    expect(result.current.allCards.find((card) => card.profile === 'research-v2')).toMatchObject({
      running: true,
      unread: true,
    });
    host.emit('tool.complete', {
      tool_id: 'dm-tool',
      name: 'message_agent',
      result: JSON.stringify({
        status: 'queued',
        delivery_id: 'delivery-1',
        process_id: 'process-1',
        to: '@research-v2',
      }),
    });
    host.emit('message.complete', { text: 'Research is underway.' });
    host.histories.research = [
      { role: 'user', content: 'Message from Chief: Find evidence', rowId: 3 },
      { role: 'assistant', content: 'Three primary sources', rowId: 4 },
    ];
    host.emit('background.complete', { task_id: 'process-1', text: 'Three primary sources' });
    expect(result.current.allCards.find((card) => card.profile === 'research-v2')).toMatchObject({
      running: false,
      unread: true,
      subtitle: expect.stringContaining('Three primary sources'),
    });
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() =>
      expect(result.current.thread.messages.map((m) => m.text)).toEqual([
        'Message from Chief: Find evidence',
        'Three primary sources',
      ])
    );
    expect(result.current.allCards.find((card) => card.profile === 'research-v2')).toMatchObject({
      unread: false,
      running: false,
    });
  });

  it('discovers a target session whose first completion precedes the session-list refresh', async () => {
    const host = setup();
    host.sessions = [session('chief', null)];
    const { result } = await openChief();
    host.sessions = [...host.sessions, session('new-dm', 'research-v2')];
    host.histories['new-dm'] = [
      { role: 'user', content: 'Message from Chief: Inspect this', rowId: 2 },
      { role: 'assistant', content: 'Inspection complete', rowId: 3 },
    ];
    host.emit('message.complete', { text: 'Inspection complete' }, 'new-dm');
    await waitFor(() =>
      expect(result.current.allCards.find((card) => card.profile === 'research-v2')?.subtitle).toBe(
        'Inspection complete'
      )
    );
    expect(result.current.selectedProfile).toBeNull();
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() =>
      expect(result.current.thread.messages.map((m) => m.text)).toEqual([
        'Message from Chief: Inspect this',
        'Inspection complete',
      ])
    );
  });

  it('refreshes a visible target DM when delegated turns arrive without duplicating the streamed reply', async () => {
    const host = setup();
    const { result } = await openChief();
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() =>
      expect(result.current.thread.loaded && result.current.activeSessionId === 'research').toBe(
        true
      )
    );
    host.histories.research = [
      { role: 'user', content: 'Delegated question', rowId: 3 },
      { role: 'assistant', content: 'Delegated answer', rowId: 4 },
    ];
    host.emit('message.start', {}, 'research');
    host.emit('message.complete', { text: 'Delegated answer' }, 'research');
    await waitFor(() =>
      expect(result.current.thread.messages.map((m) => m.text)).toEqual([
        'Delegated question',
        'Delegated answer',
      ])
    );
  });

  it('opens a newly discovered canonical Bot Chat instead of a previously cached DM', async () => {
    const host = setup();
    host.sessions[1] = session('research', 'research-v2', 'Older conversation');
    const { result } = await openChief();
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() => expect(result.current.thread.messages[0]?.text).toBe('Earlier work'));
    act(() => result.current.selectProfile(null));
    host.sessions.push(session('canonical-research', 'research-v2'));
    host.histories['canonical-research'] = [
      { role: 'assistant', content: 'Canonical delegated result' },
    ];
    host.emit('message.complete', { text: 'Canonical delegated result' }, 'canonical-research');
    await waitFor(() =>
      expect(result.current.allCards.find((card) => card.profile === 'research-v2')?.subtitle).toBe(
        'Canonical delegated result'
      )
    );
    act(() => result.current.selectProfile('research-v2'));
    await waitFor(() => expect(result.current.activeSessionId).toBe('canonical-research'));
    await waitFor(() =>
      expect(result.current.thread.messages.map((m) => m.text)).toEqual([
        'Canonical delegated result',
      ])
    );
  });

  it('keeps a target active until all of its named delegations settle', async () => {
    const host = setup();
    const { result } = await openChief();
    for (const id of ['one', 'two']) {
      host.emit('tool.start', {
        tool_id: id,
        name: 'message_agent',
        args: { target: 'research-v2', message: id },
      });
      host.emit('tool.complete', {
        tool_id: id,
        name: 'message_agent',
        result: JSON.stringify({ status: 'queued', process_id: `process-${id}` }),
      });
    }
    host.emit('background.complete', { task_id: 'process-one', text: 'First result' });
    expect(result.current.allCards.find((card) => card.profile === 'research-v2')?.running).toBe(
      true
    );
    host.emit('background.complete', { task_id: 'process-two', text: 'Second result' });
    expect(result.current.allCards.find((card) => card.profile === 'research-v2')?.running).toBe(
      false
    );
    await act(async () => {});
  });

  it('does not attribute remote or peer deliveries to a similarly named local Bot', async () => {
    const host = setup();
    const { result } = await openChief();
    await act(async () => {
      for (const target of ['research-v2@remote', 'peer/research-v2']) {
        host.emit('tool.start', {
          tool_id: target,
          name: 'message_agent',
          args: { target, message: 'Remote task' },
        });
      }
    });
    expect(result.current.allCards.find((card) => card.profile === 'research-v2')).toMatchObject({
      running: false,
      unread: false,
    });
  });

  it('refreshes Chief history and preserves a background recovery without injecting a receipt bubble', async () => {
    const host = setup();
    const { result } = await openChief();
    host.histories.chief = [
      ...host.histories.chief,
      { role: 'user', content: 'Persisted delegation result', rowId: 5 },
    ];
    host.emit('background.complete', { task_id: 'bg-1', text: 'Background evidence ready' });
    expect(result.current.thread.messages.some((m) => m.text === 'Background evidence ready')).toBe(
      false
    );
    expect(result.current.taskRecoveries).toMatchObject([
      { status: 'recovered', result: 'Background evidence ready' },
    ]);
    await waitFor(() =>
      expect(
        result.current.thread.messages.some((m) => m.text === 'Persisted delegation result')
      ).toBe(true)
    );
    expect(
      result.current.thread.messages.filter((m) => m.text === 'Background evidence ready')
    ).toHaveLength(0);
    host.emit('background.complete', { task_id: 'bg-1', text: 'Background evidence ready' });
    await act(async () => {});
    expect(
      result.current.thread.messages.filter((m) => m.text === 'Background evidence ready')
    ).toHaveLength(0);
    expect(result.current.taskRecoveries).toHaveLength(1);
    expect(result.current.taskRecoveries).toMatchObject([
      { status: 'recovered', result: 'Background evidence ready' },
    ]);
  });

  it('reloads durable notification turns on a textless subagent completion', async () => {
    const host = setup();
    const { result } = await openChief();
    host.histories.chief = [
      { role: 'user', content: 'Completion notification from Hermes', rowId: 8 },
    ];
    host.emit('subagent.complete', { subagent_id: 'child-1' });
    await waitFor(() =>
      expect(result.current.thread.messages[0]?.text).toBe('Completion notification from Hermes')
    );
  });

  it('settles the named process target without a receipt bubble and shows its later durable assistant reply', async () => {
    const host = setup();
    const { result } = await openChief();
    host.emit('tool.start', {
      tool_id: 'real-dm',
      name: 'message_agent',
      args: { target: 'research-v2', message: 'Find facts' },
    });
    host.emit('tool.complete', {
      tool_id: 'real-dm',
      name: 'message_agent',
      result: JSON.stringify({
        status: 'queued',
        process_id: 'dm-process-7',
        delivery_id: 'dm-delivery-7',
      }),
    });
    host.emit('message.complete', { text: 'I will summarize the results.' });
    const notification =
      '[IMPORTANT: Background process dm-process-7 exited (exit code 0).\nCommand: python bot_mode_dm.py\nOutput:\n{"status":"settled","reply":"Verified facts","delivery_id":"dm-delivery-7"}]';
    host.emit('message.start', {
      display_kind: 'process_complete',
      display_text: 'Background Process Finished',
      text: notification,
    });
    expect(result.current.thread.messages.some((m) => m.text.includes('Verified facts'))).toBe(
      false
    );
    expect(result.current.thread.messages.some((m) => m.id.startsWith('completion:'))).toBe(false);
    expect(result.current.taskRecoveries).toMatchObject([
      { status: 'recovered', result: expect.stringContaining('Verified facts') },
    ]);
    expect(result.current.allCards.find((card) => card.profile === 'research-v2')).toMatchObject({
      running: false,
      unread: true,
      subtitle: expect.stringContaining('Verified facts'),
    });
    host.histories.chief = [
      { role: 'user', content: notification, rowId: 9 },
      { role: 'assistant', content: 'Verified facts', rowId: 10 },
    ];
    host.emit('message.complete', { text: '' });
    await waitFor(() =>
      expect(
        result.current.thread.messages.filter((m) => m.text.includes('Verified facts'))
      ).toHaveLength(1)
    );
    expect(result.current.thread.messages.some((m) => m.text === notification)).toBe(false);
    expect(result.current.thread.messages.some((m) => m.id.startsWith('completion:'))).toBe(false);
  });

  it('does not replace a newer streamed assistant reply with a stale completion snapshot', async () => {
    const host = setup();
    const { result } = await openChief();
    let resolveHistory!: (history: BotHistoryMessage[]) => void;
    host.api.getHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        })
    );
    host.emit('subagent.complete', { subagent_id: 'child-race' });
    await waitFor(() => expect(resolveHistory).toBeTypeOf('function'));
    host.emit('message.start', {});
    host.emit('message.delta', { text: 'Fresh summary' });
    await act(async () => resolveHistory([{ role: 'assistant', content: 'Stale snapshot' }]));
    expect(result.current.thread.draft).toBe('Fresh summary');
    expect(result.current.thread.messages.some((m) => m.text === 'Stale snapshot')).toBe(false);
  });

  it('reads history again when a second completion arrives during an outstanding refresh', async () => {
    const host = setup();
    const { result } = await openChief();
    let resolveHistory!: (history: BotHistoryMessage[]) => void;
    host.api.getHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        })
    );
    host.emit('subagent.complete', { subagent_id: 'first' });
    host.histories.chief = [{ role: 'user', content: 'Both results persisted', rowId: 10 }];
    host.emit('subagent.complete', { subagent_id: 'second' });
    await act(async () =>
      resolveHistory([{ role: 'user', content: 'First result only', rowId: 9 }])
    );
    await waitFor(() =>
      expect(result.current.thread.messages.map((m) => m.text)).toEqual(['Both results persisted'])
    );
  });

  it('ignores unscoped and mismatched completion events', async () => {
    const host = setup();
    const { result } = await openChief();
    const before = result.current.thread.messages;
    host.emit('background.complete', {
      task_id: 'wrong',
      text: 'Wrong thread',
      session_id: 'research',
    });
    act(() =>
      host.api.onEvent.mock.calls.forEach(([listener]) =>
        listener({
          type: 'background.complete',
          payload: { text: 'No scope' },
          ownerId: 1,
          receivedAt: Date.now(),
        })
      )
    );
    await act(async () => {});
    expect(result.current.thread.messages).toEqual(before);
  });
});

describe('empty assistant projection', () => {
  it('drops whitespace placeholders between tools without swallowing the next result', () => {
    expect(
      projectBotHistory([
        { role: 'user', content: 'Find sources' },
        { role: 'tool', content: 'search result' },
        { role: 'assistant', content: ' \n\t ' },
        { role: 'tool', content: 'second result' },
        { role: 'assistant', content: [{ text: '  ' }, { type: 'tool_use' }] },
        { role: 'assistant', content: 'Report ready' },
      ]).map((m) => m.text)
    ).toEqual(['Find sources', 'Report ready']);
  });

  it('preserves artifacts and proposal/approval text while dropping plain empty assistants', () => {
    const messages = projectBotHistory([
      {
        role: 'tool',
        toolName: 'write_file',
        toolArgs: { path: '/tmp/report.md' },
        toolStatus: 'complete',
        toolResult: { path: '/tmp/report.md', success: true },
        content: '',
      },
      { role: 'assistant', content: '  ' },
      { role: 'assistant', content: '```newcc-bot-draft\n{}\n```' },
      { role: 'assistant', content: 'Approval required: run the command?' },
      { role: 'assistant', content: '' },
    ]);
    expect(messages.filter((m) => !m.text.trim() && !m.artifactPaths?.length)).toEqual([]);
    expect(messages.flatMap((m) => m.artifactPaths ?? [])).toContain('/tmp/report.md');
    expect(messages.some((m) => m.text.includes('newcc-bot-draft'))).toBe(true);
    expect(messages.some((m) => m.text.includes('Approval required'))).toBe(true);
  });
});
