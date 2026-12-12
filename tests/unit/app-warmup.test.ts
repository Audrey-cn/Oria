import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { createElement, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useBotShell,
  type BotShellController,
} from '../../src/modules/bot-shell/hooks/useBotShell';
import { useBotTimelineScroll } from '../../src/modules/bot-shell/hooks/useBotTimelineScroll';
import {
  clearCompanionScreenCache,
  useCompanionScreen,
} from '../../src/modules/bot-shell/hooks/useCompanionScreen';
import { useOriaCoreDesktopChanges } from '../../src/modules/oria-shell/hooks/useOriaCoreDesktopChanges';
import {
  prepareWorkspaceCode,
  scheduleOriaAppWarmup,
  scheduleRecentSessionHistoryWarmup,
} from '../../src/modules/oria-shell/model/appWarmup';
import {
  getCachedMemoryVaultList,
  invalidateMemoryVaultListCache,
} from '../../src/shared/lib/memoryVaultCache';
import {
  getCachedRemoteHostPrecheck,
  invalidateRemoteHostPrecheckCache,
  precheckBoundRemoteHosts,
} from '../../src/shared/lib/remoteHostPrecheckCache';
import { createOriaCoreHistoryService } from '../../electron/modules/oria-engine/service-history';

const { record } = vi.hoisted(() => ({ record: vi.fn<(loader: string) => void>() }));

vi.mock('../../src/modules/bot-shell', () => ({
  useBotShellMode: { preload: () => record('bot shell') },
  preloadDefaultCompanionConfig: () => record('companion config'),
}));
vi.mock('../../src/modules/chat-shell', async () => ({
  ...(await import('../../src/modules/chat-shell/components/useMainScrollController')),
  loadMessageList: () => record('message list'),
  preloadSettingsPanel: () => record('settings panel'),
}));
vi.mock('../../src/modules/oria-shell/components/renderOriaCoreShellFrame', () => ({
  preloadDesktopWorkspace: () => record('workspace'),
  preloadChatSearchPalette: () => record('search palette'),
  preloadProfileHandoffDialog: () => record('profile handoff'),
  preloadForkDialog: () => record('fork dialog'),
  preloadCodexRunLogModal: () => record('run log'),
}));
vi.mock('../../src/modules/oria-shell/components/renderOriaCoreSettingsOverlay', () => ({
  preloadSettingsCapabilitySection: () => record('capability settings'),
  preloadArtifactsSettingsSection: () => record('artifacts settings'),
  preloadOpsSettingsSection: () => record('ops settings'),
  requestSettingsSubsectionWarmup: () => record('subsection warmup'),
}));
vi.mock('../../src/widgets/memory-starmap', () => {
  record('memory starmap');
  return { MemoryStarmapWorkspace: () => null };
});
vi.mock('../../src/modules/oria-shell/components/OriaCoreBrowserTab', () => {
  record('browser');
  return {};
});
vi.mock('../../src/widgets/terminal', () => {
  record('terminal');
  return {};
});

describe('Oria app warmup', () => {
  let cancel: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.stubGlobal('cancelIdleCallback', undefined);
    record.mockClear();
  });

  afterEach(() => {
    cancel?.();
    invalidateRemoteHostPrecheckCache();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('starts code during the splash without runtime reads, even if one import fails', async () => {
    const list = vi.fn().mockResolvedValue({ connections: [] });
    vi.stubGlobal('electronAPI', { ssh: { list } });
    record.mockImplementationOnce(() => {
      throw new Error('optional chunk unavailable');
    });
    await prepareWorkspaceCode();
    await vi.dynamicImportSettled();
    expect(record.mock.calls.flat()).toEqual(
      expect.arrayContaining([
        'message list',
        'bot shell',
        'workspace',
        'settings panel',
        'memory starmap',
        'search palette',
        'subsection warmup',
        'profile handoff',
        'fork dialog',
        'run log',
        'browser',
        'terminal',
      ])
    );
    expect(record).not.toHaveBeenCalledWith('companion config');
    expect(list).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts independent runtime reads on mount and cancels the discarded StrictMode effect', async () => {
    const list = vi.fn().mockResolvedValue({ connections: [] });
    vi.stubGlobal('electronAPI', { ssh: { list } });
    scheduleOriaAppWarmup()?.();
    cancel = scheduleOriaAppWarmup();
    await vi.advanceTimersByTimeAsync(0);
    expect(record.mock.calls.flat()).toEqual(['companion config']);
    expect(list).toHaveBeenCalledOnce();
  });

  it('prefetches immediately after the authoritative list and respects cancellation', async () => {
    const read = vi.fn(async (_signal: AbortSignal) => {});
    scheduleRecentSessionHistoryWarmup(read)?.();
    cancel = scheduleRecentSessionHistoryWarmup(read);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0][0].aborted).toBe(false);
    cancel?.();
    expect(read.mock.calls[0][0].aborted).toBe(true);
  });

  it('does not warm other surfaces or sessions in a detached thread', async () => {
    window.history.replaceState({}, '', '?windowType=thread');
    try {
      const read = vi.fn();
      await prepareWorkspaceCode();
      scheduleOriaAppWarmup();
      scheduleRecentSessionHistoryWarmup(read);
      await vi.advanceTimersByTimeAsync(0);
      expect(record.mock.calls.flat()).toEqual(['message list']);
      expect(read).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });
});

describe('session history prefetch', () => {
  const ownerLifecycle = {
    ownerGeneration: () => 0,
    requireOwnerGeneration: () => undefined,
  };

  it.each([
    ['prefetchHistoryWindow', new Error('history has no supported page boundary')],
    ['getHistoryWindow', new Error('history cursor is no longer in the transcript')],
    [
      'getHistoryWindow',
      Object.assign(new Error('Gateway rejected history paging'), { code: 4008 }),
    ],
  ] as const)('%s retries the latest history without pagination', async (method, error) => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({
        messages: [{ role: 'assistant', content: 'Legacy conversation' }],
      });
    const requireOwner = vi.fn();
    const hubRest = vi.fn();
    const history = createOriaCoreHistoryService({
      ...ownerLifecycle,
      supervisor: { request },
      hubRest,
      ownedDurableSessionTarget: vi.fn(),
      requireOwner,
      hasLiveSession: () => true,
      liveSessionId: () => 'showcase-live',
      liveSessionProfileParams: () => ({ profile: 'work' }),
    });

    await expect(history[method](2, { sessionId: 'showcase' })).resolves.toEqual({
      messages: [{ role: 'assistant', content: 'Legacy conversation' }],
      previousCursor: null,
    });
    expect(request.mock.calls).toEqual([
      ['session.history', { session_id: 'showcase-live', profile: 'work', page_limit: 100 }],
      ['session.history', { session_id: 'showcase-live', profile: 'work' }],
    ]);
    expect(requireOwner.mock.calls).toEqual(method === 'getHistoryWindow' ? [[2, 'showcase']] : []);
    expect(hubRest).not.toHaveBeenCalled();
  });

  it('reads a paged history window without claiming renderer ownership', async () => {
    const request = vi.fn().mockResolvedValue({
      messages: [{ role: 'assistant', content: 'Hello secret', row_id: 9 }],
      previous_cursor: 9,
    });
    const requireOwner = vi.fn();
    const history = createOriaCoreHistoryService({
      ...ownerLifecycle,
      supervisor: { request },
      vault: { redactVaultSecrets: (value) => value.replaceAll('secret', '[REDACTED]') },
      hubRest: vi.fn(),
      ownedDurableSessionTarget: vi.fn(),
      requireOwner,
      hasLiveSession: () => true,
      liveSessionId: () => 'live-session',
      liveSessionProfileParams: () => ({ profile: 'work' }),
    });

    await expect(history.prefetchHistoryWindow(1, { sessionId: 'session' })).resolves.toEqual({
      messages: [{ role: 'assistant', content: 'Hello [REDACTED]', rowId: 9 }],
      previousCursor: 9,
    });
    expect(request).toHaveBeenCalledExactlyOnceWith('session.history', {
      session_id: 'live-session',
      page_limit: 100,
      profile: 'work',
    });
    expect(requireOwner).not.toHaveBeenCalled();
  });

  it('prefetches a bounded durable window for a session without a live handle', async () => {
    const request = vi.fn();
    const hubRest = vi.fn().mockResolvedValue({
      profile: 'work',
      messages: Array.from({ length: 101 }, (_, index) => ({
        id: index + 1,
        role: 'user',
        content: `Message ${index + 1}`,
      })),
    });
    const requireOwner = vi.fn();
    const history = createOriaCoreHistoryService({
      ...ownerLifecycle,
      supervisor: { request },
      hubRest,
      ownedDurableSessionTarget: () => ({
        ownershipSessionId: 'listed-session',
        storedSessionId: 'stored-session',
        profile: 'work',
      }),
      requireOwner,
      hasLiveSession: () => false,
      liveSessionId: (sessionId) => sessionId,
      liveSessionProfileParams: () => ({}),
    });

    const page = await history.prefetchHistoryWindow(1, { sessionId: 'listed-session' });

    expect(request).not.toHaveBeenCalled();
    expect(page.messages).toHaveLength(100);
    expect(page.messages[0]).toMatchObject({ rowId: 2, content: 'Message 2' });
    expect(page.previousCursor).toBe(2);
    expect(hubRest).toHaveBeenCalledExactlyOnceWith(
      '/api/sessions/stored-session/messages?order=latest&limit=101',
      { profile: 'work' }
    );
    expect(requireOwner).not.toHaveBeenCalled();
  });
});

describe('warm session switching', () => {
  afterEach(() => {
    cleanup();
    clearCompanionScreenCache();
    vi.unstubAllGlobals();
  });

  it('revalidates a previously connected screen before reopening its socket on a second mount', async () => {
    const endpoint = { host: 'warm-mini.local' };
    const wsUrl = 'ws://127.0.0.1:41234/0123456789abcdef0123456789abcdef';
    const connected = {
      ...endpoint,
      state: 'connected',
      wsUrl,
      remoteOs: 'darwin',
      vncPassword: null,
    } as const;
    const nextPoll = Promise.withResolvers<typeof connected>();
    const companionScreenStatus = vi
      .fn()
      .mockResolvedValueOnce(connected)
      .mockReturnValue(nextPoll.promise);
    vi.stubGlobal('electronAPI', { sandbox: { companionScreenStatus } });

    const first = renderHook(() => useCompanionScreen(endpoint));
    await waitFor(() => expect(first.result.current.status).toMatchObject({ state: 'connected' }));
    first.unmount();

    const renders: string[] = [];
    const second = renderHook(() => {
      const screen = useCompanionScreen(endpoint);
      renders.push(screen.status.state);
      return screen;
    });

    expect(renders).toEqual(['checking']);
    expect(second.result.current.status).not.toHaveProperty('wsUrl');
    await act(async () => nextPoll.resolve(connected));
    expect(second.result.current.status).toMatchObject({ state: 'connected', wsUrl });
  });

  it('follows initial Bot history, resize, and new messages until the user scrolls up', () => {
    let scrollHeight = 0;
    let notifyResize: (() => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notifyResize = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    function Timeline({ count }: { count: number }) {
      const scroll = useBotTimelineScroll({
        controller: {
          thread: { messages: Array.from({ length: count }, () => ({})), draft: '', loaded: true },
        } as BotShellController,
        conversationKey: 'bot-initial-history',
        isVisible: true,
        stageCanvasOpen: false,
        pendingPrompt: null,
        revealReplyOnCloseRef: useRef(false),
      });
      return createElement(
        'div',
        { ref: scroll.timeline, role: 'log' },
        createElement('div', { className: 'bot-messages' })
      );
    }
    const { getByRole, rerender } = render(createElement(Timeline, { count: 0 }));
    const timeline = getByRole('log');
    Object.defineProperty(timeline, 'scrollHeight', { get: () => scrollHeight });

    scrollHeight = 800;
    rerender(createElement(Timeline, { count: 3 }));
    expect(timeline.scrollTop).toBe(800);

    scrollHeight = 900;
    expect(notifyResize).toBeDefined();
    notifyResize?.();
    expect(timeline.scrollTop).toBe(900);

    scrollHeight = 1_000;
    rerender(createElement(Timeline, { count: 4 }));
    expect(timeline.scrollTop).toBe(1_000);

    fireEvent.wheel(timeline, { deltaY: -120 });
    fireEvent.scroll(timeline, { target: { scrollTop: 500 } });
    scrollHeight = 1_200;
    rerender(createElement(Timeline, { count: 5 }));
    expect(timeline.scrollTop).toBe(500);
  });

  it('defers workspace changes until the visible session is owned', async () => {
    const readWorkspaceChanges = vi
      .fn()
      .mockRejectedValue(new Error('Renderer 2 does not own Oria session warm-workspace'));
    vi.stubGlobal('electronAPI', { oriaCore: { readWorkspaceChanges } });
    const { result, rerender } = renderHook(
      ({ ownershipPending }) =>
        useOriaCoreDesktopChanges('warm-workspace', true, [], ownershipPending),
      { initialProps: { ownershipPending: true } }
    );

    expect(readWorkspaceChanges).not.toHaveBeenCalled();
    expect(result.current.changesRead.error).toBeNull();

    readWorkspaceChanges.mockResolvedValue({
      rootPath: '/work',
      changedFiles: [{ path: 'notes.txt', kind: 'modified' }],
    });
    rerender({ ownershipPending: false });
    await waitFor(() => expect(result.current.changedFileCount).toBe(1));
    expect(result.current.changesRead.error).toBeNull();
  });

  it('keeps an ownership rejection out of the workspace error state', async () => {
    const readWorkspaceChanges = vi
      .fn()
      .mockRejectedValueOnce(new Error('Renderer 2 does not own Oria session warm-workspace'))
      .mockResolvedValueOnce({ rootPath: '/work', changedFiles: [] });
    vi.stubGlobal('electronAPI', { oriaCore: { readWorkspaceChanges } });
    const { result } = renderHook(() => useOriaCoreDesktopChanges('warm-workspace', true));
    await waitFor(() => expect(result.current.changesRead.loading).toBe(false));
    expect(result.current.changesRead.error).toBeNull();

    await act(() => result.current.refreshChanges());
    expect(result.current.changesRead.hasLoaded).toBe(true);
  });

  it('shows prefetched inactive Bot history throughout the ownership claim', async () => {
    const profiles = [
      { profile: 'warm-alpha', name: 'Alpha' },
      { profile: 'warm-beta', name: 'Beta' },
      { profile: 'warm-gamma', name: 'Gamma' },
    ];
    const sessions = profiles.map(({ profile }, index) => ({
      sessionId: profile,
      profile,
      title: 'Bot Chat',
      workspaceKind: 'projectless',
      archived: false,
      parentSessionId: null,
      source: 'desktop',
      updatedAt: new Date(Date.UTC(2026, 11, 8 - index)).toISOString(),
    }));
    const claim = Promise.withResolvers<void>();
    const activateSession = vi.fn(async (id: string) => {
      if (id === 'warm-beta') await claim.promise;
    });
    const getHistory = vi.fn(async () => [{ role: 'assistant', content: 'Full conversation' }]);
    const warmPage = {
      messages: [{ role: 'assistant', content: 'Warm conversation' }],
      previousCursor: null,
    };
    const prefetch = Promise.withResolvers<typeof warmPage>();
    const prefetchHistoryWindow = vi
      .fn()
      .mockReturnValueOnce(prefetch.promise)
      .mockResolvedValue(warmPage);
    const idleCallbacks: IdleRequestCallback[] = [];
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) =>
      idleCallbacks.push(callback)
    );
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        listProfiles: async () => profiles.map(({ profile }) => profile),
        getProfileCatalog: async () => ({ activeProfile: null, profiles }),
        listSessions: async () => sessions,
        onEvent: () => () => {},
        activateSession,
        getHistory,
        prefetchHistoryWindow,
      },
    });

    const betaLoading: boolean[] = [];
    const { result } = renderHook(() => {
      const bot = useBotShell();
      if (bot.activeSessionId === 'warm-beta') betaLoading.push(bot.thread.loading);
      return bot;
    });
    await waitFor(() => expect(result.current.activeSessionId).toBe('warm-alpha'));
    expect(activateSession).toHaveBeenCalledExactlyOnceWith('warm-alpha');
    expect(prefetchHistoryWindow).not.toHaveBeenCalled();
    // The second inactive card waits for the first request to settle and for the next idle slot.
    const idle = { didTimeout: false, timeRemaining: () => 10 };
    await act(async () => {
      idleCallbacks.shift()?.(idle);
    });
    expect(prefetchHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: 'warm-beta' });
    expect(idleCallbacks).toHaveLength(0);
    await act(async () => prefetch.resolve(warmPage));
    await act(async () => idleCallbacks.shift()?.(idle));
    expect(prefetchHistoryWindow).toHaveBeenLastCalledWith({ sessionId: 'warm-gamma' });
    expect(activateSession).toHaveBeenCalledTimes(1);

    const beta = result.current.allCards.find((card) => card.profile === 'warm-beta')!;
    act(() => result.current.selectBot(beta));
    expect(result.current.thread).toMatchObject({
      loaded: true,
      loading: false,
      messages: [{ text: 'Warm conversation' }],
    });
    expect(activateSession).toHaveBeenLastCalledWith('warm-beta');
    expect(result.current.activeHistoryPrefetched).toBe(true);

    await act(async () => claim.resolve());
    expect(result.current.thread.messages[0]?.text).toBe('Full conversation');
    expect(result.current.activeHistoryPrefetched).toBe(false);
    expect(betaLoading).not.toContain(true);
  });
});

describe('bound remote host precheck', () => {
  afterEach(() => {
    invalidateRemoteHostPrecheckCache();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shares concurrent probes, caches the results for 30 seconds and clears on invalidation', async () => {
    vi.useFakeTimers();
    const connections = [{ id: 'mini' }, { id: 'two' }, { id: 'three' }, { id: 'four' }];
    const health = { status: 'connected', health: 'healthy', rttMs: 23 };
    const discoveredHosts = [{ host: 'mini.local' }];
    const list = vi.fn().mockResolvedValue({ connections });
    const getHealthStatus = vi.fn().mockResolvedValue(health);
    const discoverLocalHosts = vi.fn().mockResolvedValue(discoveredHosts);
    vi.stubGlobal('electronAPI', { ssh: { list, getHealthStatus, discoverLocalHosts } });

    const first = precheckBoundRemoteHosts();
    expect(precheckBoundRemoteHosts()).toBe(first);
    await first;
    expect(getCachedRemoteHostPrecheck()).toEqual({
      connections,
      healthById: { mini: health, two: health, three: health },
      discoveredHosts,
      checkedAt: Date.now(),
    });
    await precheckBoundRemoteHosts();
    expect(list).toHaveBeenCalledTimes(1);
    expect(getHealthStatus.mock.calls.flat()).toEqual(['mini', 'two', 'three']);
    expect(discoverLocalHosts).toHaveBeenCalledTimes(1);

    invalidateRemoteHostPrecheckCache();
    expect(getCachedRemoteHostPrecheck()).toBeUndefined();
    await precheckBoundRemoteHosts();
    expect(list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getCachedRemoteHostPrecheck()).toBeUndefined();
    await precheckBoundRemoteHosts();
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('keeps the saved connections when probing and discovery fail', async () => {
    const offline = vi.fn().mockRejectedValue(new Error('offline'));
    const list = vi.fn().mockResolvedValueOnce({ connections: [{ id: 'mini' }] });
    list.mockRejectedValue(new Error('offline'));
    vi.stubGlobal('electronAPI', {
      ssh: { list, getHealthStatus: offline, discoverLocalHosts: offline },
    });

    await precheckBoundRemoteHosts();
    expect(getCachedRemoteHostPrecheck()).toMatchObject({
      connections: [{ id: 'mini' }],
      healthById: {},
    });
    invalidateRemoteHostPrecheckCache();
    await precheckBoundRemoteHosts();
    expect(getCachedRemoteHostPrecheck()).toBeUndefined();
  });

  it('discards an in-flight result invalidated by a host change', async () => {
    const list = vi.fn().mockResolvedValue({ connections: [{ id: 'removed' }] });
    vi.stubGlobal('electronAPI', { ssh: { list } });

    const first = precheckBoundRemoteHosts();
    await Promise.resolve();
    invalidateRemoteHostPrecheckCache();
    await first;
    expect(getCachedRemoteHostPrecheck()).toBeUndefined();
  });
});

describe('memory vault listing cache', () => {
  afterEach(() => {
    invalidateMemoryVaultListCache();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shares pending and fresh reads and refreshes after invalidation or expiry', async () => {
    vi.useFakeTimers();
    const listing = { notes: [] };
    const list = vi.fn().mockResolvedValue(listing);
    vi.stubGlobal('electronAPI', { memoryVault: { list } });

    const first = getCachedMemoryVaultList();
    expect(getCachedMemoryVaultList()).toBe(first);
    await expect(first).resolves.toBe(listing);
    await expect(getCachedMemoryVaultList()).resolves.toBe(listing);
    expect(list).toHaveBeenCalledTimes(1);

    invalidateMemoryVaultListCache();
    await getCachedMemoryVaultList();
    expect(list).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(15_000);
    await getCachedMemoryVaultList();
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('does not let a pre-invalidation read replace a newer result', async () => {
    let resolveOld: (listing: object) => void = () => {};
    const old = new Promise((resolve) => {
      resolveOld = resolve;
    });
    const latest = { notes: ['new'] };
    const list = vi.fn().mockReturnValueOnce(old).mockResolvedValue(latest);
    vi.stubGlobal('electronAPI', { memoryVault: { list } });

    const pending = getCachedMemoryVaultList();
    await Promise.resolve();
    invalidateMemoryVaultListCache();
    await expect(getCachedMemoryVaultList()).resolves.toBe(latest);
    resolveOld({ notes: ['old'] });
    await pending;
    await expect(getCachedMemoryVaultList()).resolves.toBe(latest);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('retries a rejected read', async () => {
    const listing = { notes: [] };
    const list = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(listing);
    vi.stubGlobal('electronAPI', { memoryVault: { list } });

    await expect(getCachedMemoryVaultList()).rejects.toThrow('unavailable');
    await expect(getCachedMemoryVaultList()).resolves.toBe(listing);
    expect(list).toHaveBeenCalledTimes(2);
  });
});
