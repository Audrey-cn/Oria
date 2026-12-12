import { cleanup, fireEvent, render } from '@testing-library/react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../src/entities/session';
import { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import { renderOriaCoreConversationSurface } from '../../src/modules/oria-shell/components/renderOriaCoreConversationSurface';
import type {
  OriaCoreHistoryMessageView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';

vi.mock('../../src/widgets/composer', () => ({
  InputArea: ({ input, onInputChange }: { input: string; onInputChange(value: string): void }) => (
    <textarea
      aria-label="Conversation draft"
      value={input}
      onChange={(event) => onInputChange(event.target.value)}
    />
  ),
}));
vi.mock('../../src/features/usage-tracking', () => ({ UsageWelcomeDashboard: () => null }));
vi.mock('../../src/modules/oria-shell/components/OriaCoreConversationMessageList', () => ({
  OriaCoreConversationMessageList: ({ messages }: { messages: ChatMessage[] }) => (
    <div data-test-conversation-messages>
      {messages.map((message) => (
        <p key={message.id}>{message.content}</p>
      ))}
    </div>
  ),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function message(content: string): ChatMessage {
  return { id: content, role: 'assistant', content, timestamp: new Date('2026-11-30T00:00:00Z') };
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
}

function session(sessionId: string): OriaCoreSessionView {
  return {
    sessionId,
    storedSessionId: `stored-${sessionId}`,
    parentSessionId: null,
    title: sessionId,
    workspaceKind: 'projectless',
    projectId: null,
    cwd: null,
    profile: null,
    updatedAt: '2026-11-30T00:00:00.000Z',
    pinned: false,
    semanticArchive: null,
  };
}

function installApi(sessionIds = ['wave5a-A', 'wave5a-B']) {
  const activateSession = vi.fn(async (_sessionId: string) => undefined);
  const getHistory = vi.fn(async (sessionId: string): Promise<OriaCoreHistoryMessageView[]> => [
    { role: 'user', content: `History ${sessionId}`, rowId: 1 },
  ]);
  Object.assign(window, {
    electronAPI: {
      oriaCore: {
        listProfiles: vi.fn(async () => []),
        listSessions: vi.fn(async (options: { archived?: string }) =>
          options.archived === 'only' ? [] : sessionIds.map(session)
        ),
        listProfileHandoffWorkflows: vi.fn(async () => ({
          workflows: [],
          handoffs: [],
          tombstones: [],
        })),
        reconcileProfileHandoffs: vi.fn(async () => ({ repaired: [], recoveryRequired: [] })),
        getStatus: vi.fn(async () => ({ state: 'ready', version: 'test', commit: 'test' })),
        onEvent: vi.fn(() => vi.fn()),
        onStatus: vi.fn(() => vi.fn()),
        activateSession,
        getHistory,
        listApprovals: vi.fn(async () => []),
        activateWorkspace: vi.fn(async () => ({ ok: true, cwd: null })),
      },
    },
  });
  return { activateSession, getHistory };
}

describe('Wave 5A real hook session switching', () => {
  let renderer: RenderedTree | undefined;
  let chat!: ReturnType<typeof useOriaCoreChat>;

  async function mount() {
    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(chat.sessionsAreAuthoritative).toBe(true);
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('shows cached messages synchronously while activation IPC remains pending', async () => {
    const api = installApi();
    await mount();
    await act(async () => {
      await chat.activateSession('wave5a-A');
      await chat.activateSession('wave5a-B');
    });
    const pending = deferred<void>();
    api.activateSession.mockImplementationOnce(() => pending.promise);
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('wave5a-A');
    });
    expect(chat.projection.activeSessionId).toBe('wave5a-A');
    expect(chat.projection.messages.map((item) => item.content)).toEqual(['History wave5a-A']);
    expect(chat.loadingSessionId).toBeNull();
    await act(async () => {
      pending.resolve();
      await selection;
    });
  });

  it('hydrates the first selection from the shared message cache before activation IPC resolves', async () => {
    const api = installApi();
    const cache = await importCache();
    cache.setCachedSessionMessages('wave5a-shared-cache', [
      message('Cached before the hook mounted'),
    ]);
    await mount();
    const pending = deferred<void>();
    api.activateSession.mockImplementationOnce(() => pending.promise);
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('wave5a-shared-cache');
    });
    expect(chat.projection.activeSessionId).toBe('wave5a-shared-cache');
    expect(chat.projection.messages.map((item) => item.content)).toEqual([
      'Cached before the hook mounted',
    ]);
    expect(chat.loadingSessionId).toBeNull();
    await act(async () => {
      pending.resolve();
      await selection;
    });
    expect(chat.projection.messages.map((item) => item.content)).toEqual([
      'History wave5a-shared-cache',
    ]);
  });

  it('prefers newly hydrated history over stale shared cache after a batched switch', async () => {
    const api = installApi([]);
    const cache = await importCache();
    cache.setCachedSessionMessages('wave5a-batched-A', [message('Stale shared A')]);
    await mount();
    await act(async () => {
      await chat.activateSession('wave5a-batched-A');
      await chat.activateSession('wave5a-batched-B');
    });
    const pending = deferred<void>();
    api.activateSession.mockImplementationOnce(() => pending.promise);
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('wave5a-batched-A');
    });
    expect(chat.projection.activeSessionId).toBe('wave5a-batched-A');
    expect(chat.projection.messages.map((item) => item.content)).toEqual([
      'History wave5a-batched-A',
    ]);
    expect(chat.loadingSessionId).toBeNull();
    await act(async () => {
      pending.resolve();
      await selection;
    });
  });

  it('marks only the current cold session loading and ignores a late A response after B wins', async () => {
    const api = installApi();
    const historyA = deferred<OriaCoreHistoryMessageView[]>();
    api.getHistory.mockImplementation(async (id) =>
      id === 'wave5a-cold-A'
        ? historyA.promise
        : [{ role: 'user', content: `History ${id}`, rowId: 1 }]
    );
    await mount();
    let selectionA!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selectionA = chat.activateSession('wave5a-cold-A');
    });
    expect(chat.projection.activeSessionId).toBe('wave5a-cold-A');
    expect(chat.projection.messages).toEqual([]);
    expect(chat.loadingSessionId).toBe('wave5a-cold-A');
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.getHistory).toHaveBeenCalledWith('wave5a-cold-A');
    await act(async () => {
      await chat.activateSession('wave5a-cold-B');
    });
    expect(chat.loadingSessionId).toBeNull();
    await act(async () => {
      historyA.resolve([{ role: 'assistant', content: 'Late A must stay hidden', rowId: 2 }]);
      expect(await selectionA).toEqual({ status: 'stale' });
    });
    expect(chat.projection.activeSessionId).toBe('wave5a-cold-B');
    expect(chat.projection.messages.map((item) => item.content)).toEqual(['History wave5a-cold-B']);
    expect(chat.loadingSessionId).toBeNull();
  });

  it('retains completed live messages before and after stale nonempty history resolves', async () => {
    const api = installApi();
    await mount();
    await act(async () => {
      await chat.activateSession('wave5a-live-A');
    });
    const receive = vi.mocked(window.electronAPI.oriaCore.onEvent).mock.calls[0][0];
    act(() =>
      receive({
        ownerId: 1,
        session_id: 'wave5a-live-A',
        type: 'message.complete',
        payload: { text: 'New live answer' },
        receivedAt: Date.now(),
      })
    );
    expect(chat.projection.messages.some((item) => item.content === 'New live answer')).toBe(true);
    await act(async () => {
      await chat.activateSession('wave5a-live-B');
    });
    const pending = deferred<void>();
    api.activateSession.mockImplementationOnce(() => pending.promise);
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('wave5a-live-A');
    });
    expect(chat.projection.messages.some((item) => item.content === 'New live answer')).toBe(true);
    expect(chat.loadingSessionId).toBeNull();
    await act(async () => {
      pending.resolve();
      await selection;
    });
    expect(chat.projection.messages.some((item) => item.content === 'New live answer')).toBe(true);
  });

  it('retains a live completion received while a history response is pending', async () => {
    const api = installApi([]);
    const history = deferred<OriaCoreHistoryMessageView[]>();
    api.getHistory.mockImplementationOnce(() => history.promise);
    await mount();
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('wave5a-live-during-hydration');
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.getHistory).toHaveBeenCalledWith('wave5a-live-during-hydration');
    const receive = vi.mocked(window.electronAPI.oriaCore.onEvent).mock.calls[0][0];
    act(() =>
      receive({
        ownerId: 1,
        session_id: 'wave5a-live-during-hydration',
        type: 'message.complete',
        payload: { text: 'Completed during history read' },
        receivedAt: Date.now(),
      })
    );
    expect(
      chat.projection.messages.some((item) => item.content === 'Completed during history read')
    ).toBe(true);
    await act(async () => {
      history.resolve([{ role: 'user', content: 'Older persisted prompt', rowId: 1 }]);
      expect(await selection).toEqual({ status: 'success' });
    });
    expect(chat.projection.messages.map((item) => item.content)).toEqual([
      'Older persisted prompt',
      'Completed during history read',
    ]);
  });

  it('removes obsolete persisted rows during ordinary history reconciliation without live events', async () => {
    const api = installApi([]);
    api.getHistory.mockImplementation(async (id) =>
      id === 'wave5a-rewound-A'
        ? [
            { role: 'user', content: 'Persisted prompt', rowId: 1 },
            { role: 'assistant', content: 'Obsolete persisted answer', rowId: 2 },
          ]
        : [{ role: 'user', content: 'Other session', rowId: 1 }]
    );
    await mount();
    await act(async () => {
      await chat.activateSession('wave5a-rewound-A');
      await chat.activateSession('wave5a-rewound-B');
    });
    api.getHistory.mockResolvedValueOnce([{ role: 'user', content: 'Persisted prompt', rowId: 1 }]);
    await act(async () => {
      await chat.activateSession('wave5a-rewound-A');
    });
    expect(chat.projection.messages.map((item) => item.content)).toEqual(['Persisted prompt']);
  });

  it('deduplicates an acknowledged live answer and allows a later history rewind to remove it', async () => {
    const api = installApi([]);
    let historyA: OriaCoreHistoryMessageView[] = [
      { role: 'user', content: 'Prompt for live answer', rowId: 1 },
    ];
    api.getHistory.mockImplementation(async (id) =>
      id === 'wave5a-acknowledged-A'
        ? historyA
        : [{ role: 'user', content: 'Other session', rowId: 1 }]
    );
    await mount();
    await act(async () => {
      await chat.activateSession('wave5a-acknowledged-A');
    });
    const receive = vi.mocked(window.electronAPI.oriaCore.onEvent).mock.calls[0][0];
    act(() =>
      receive({
        ownerId: 1,
        session_id: 'wave5a-acknowledged-A',
        type: 'message.complete',
        payload: { text: 'Live answer now persisted' },
        receivedAt: Date.now(),
      })
    );
    historyA = [...historyA, { role: 'assistant', content: 'Live answer now persisted', rowId: 2 }];
    await act(async () => {
      await chat.activateSession('wave5a-acknowledged-B');
      await chat.activateSession('wave5a-acknowledged-A');
    });
    expect(
      chat.projection.messages.filter((item) => item.content === 'Live answer now persisted')
    ).toHaveLength(1);
    historyA = [{ role: 'user', content: 'Prompt for live answer', rowId: 1 }];
    await act(async () => {
      await chat.activateSession('wave5a-acknowledged-B');
      await chat.activateSession('wave5a-acknowledged-A');
    });
    expect(chat.projection.messages.map((item) => item.content)).toEqual([
      'Prompt for live answer',
    ]);
  });

  it('prewarms listed history through read-only IPC and displays it before selecting ownership', async () => {
    vi.useFakeTimers();
    try {
      const api = installApi(['wave5a-prewarm-first', 'wave5a-prewarm-second']);
      const getHistoryTimeline = vi.fn(async () => ({
        entries: [{ rowId: 20 }],
        nextCursor: null,
      }));
      const getAnchoredHistory = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
        messages: [{ role: 'user', content: `Prewarmed ${sessionId}`, rowId: 20 }],
      }));
      Object.assign(window.electronAPI.oriaCore, { getHistoryTimeline, getAnchoredHistory });
      await mount();
      expect(getHistoryTimeline).not.toHaveBeenCalled();
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(getHistoryTimeline).toHaveBeenCalledWith({
        sessionId: 'wave5a-prewarm-first',
        afterRowId: 0,
      });
      expect(getAnchoredHistory).toHaveBeenCalledWith({
        sessionId: 'wave5a-prewarm-first',
        rowId: 20,
      });
      expect(api.activateSession).not.toHaveBeenCalled();
      expect(api.getHistory).not.toHaveBeenCalled();
      const pending = deferred<void>();
      api.activateSession.mockImplementationOnce(() => pending.promise);
      let selection!: ReturnType<typeof chat.activateSession>;
      act(() => {
        selection = chat.activateSession('wave5a-prewarm-first');
      });
      expect(chat.projection.activeSessionId).toBe('wave5a-prewarm-first');
      expect(chat.projection.messages.map((item) => item.content)).toEqual([
        'Prewarmed wave5a-prewarm-first',
      ]);
      expect(chat.loadingSessionId).toBeNull();
      await act(async () => {
        pending.resolve();
        await selection;
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('prewarms the newest answer across paged human anchors and more than 100 physical rows', async () => {
    vi.useFakeTimers();
    try {
      const api = installApi(['wave5a-long-prewarm']);
      const physicalRows: OriaCoreHistoryMessageView[] = Array.from({ length: 60 }, (_, index) => [
        { role: 'user' as const, content: `Prompt ${index}`, rowId: index * 2 + 1 },
        { role: 'assistant' as const, content: `Answer ${index}`, rowId: index * 2 + 2 },
      ]).flat();
      const getHistoryTimeline = vi.fn(async ({ afterRowId }: { afterRowId: number }) => {
        const firstPage = afterRowId === 0;
        return {
          entries: Array.from({ length: 30 }, (_, index) => ({
            rowId: (index + (firstPage ? 0 : 30)) * 2 + 1,
          })),
          nextCursor: firstPage ? 59 : null,
        };
      });
      const getAnchoredHistory = vi.fn(async ({ rowId }: { rowId: number }) => {
        const offset = physicalRows.findIndex((row) => row.rowId === rowId);
        const messages = physicalRows.slice(offset, offset + 100);
        return {
          messages,
          hasOlder: offset > 0,
          hasNewer: offset + messages.length < physicalRows.length,
        };
      });
      Object.assign(window.electronAPI.oriaCore, { getHistoryTimeline, getAnchoredHistory });
      await mount();
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(getHistoryTimeline).toHaveBeenCalledTimes(2);
      expect(api.activateSession).not.toHaveBeenCalled();
      const pending = deferred<void>();
      api.activateSession.mockImplementationOnce(() => pending.promise);
      let selection!: ReturnType<typeof chat.activateSession>;
      act(() => {
        selection = chat.activateSession('wave5a-long-prewarm');
      });
      expect(chat.projection.messages.some((item) => item.content === 'Answer 59')).toBe(true);
      expect(chat.loadingSessionId).toBeNull();
      await act(async () => {
        pending.resolve();
        await selection;
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('declines prewarm when the newest human turn itself exceeds the anchored history page', async () => {
    vi.useFakeTimers();
    try {
      const api = installApi(['wave5a-incomplete-prewarm']);
      const physicalRows: OriaCoreHistoryMessageView[] = [
        { role: 'user', content: 'One tool-heavy turn', rowId: 1 },
        ...Array.from({ length: 120 }, (_, index) => ({
          role: 'tool' as const,
          content: `Tool result ${index}`,
          rowId: index + 2,
          toolName: 'read_file',
          tool_call_id: `tool-${index}`,
        })),
        { role: 'assistant', content: 'Newest answer outside the bounded page', rowId: 122 },
      ];
      const getHistoryTimeline = vi.fn(async () => ({ entries: [{ rowId: 1 }], nextCursor: null }));
      const getAnchoredHistory = vi.fn(async () => ({
        messages: physicalRows.slice(0, 100),
        hasOlder: false,
        hasNewer: true,
      }));
      Object.assign(window.electronAPI.oriaCore, { getHistoryTimeline, getAnchoredHistory });
      await mount();
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(getAnchoredHistory).toHaveBeenCalled();
      expect(api.activateSession).not.toHaveBeenCalled();
      expect(
        (await importCache()).getCachedSessionMessages('wave5a-incomplete-prewarm')
      ).toBeUndefined();
      const pending = deferred<void>();
      api.activateSession.mockImplementationOnce(() => pending.promise);
      let selection!: ReturnType<typeof chat.activateSession>;
      act(() => {
        selection = chat.activateSession('wave5a-incomplete-prewarm');
      });
      expect(chat.projection.messages).toEqual([]);
      expect(chat.loadingSessionId).toBe('wave5a-incomplete-prewarm');
      expect(chat.error).toBeNull();
      await act(async () => {
        pending.resolve();
        await selection;
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

function surfaceOptions(loadingSessionId: string | null, activeSessionId: string | null) {
  return {
    settings: { language: 'en', runMode: 'auto' },
    composerHeight: 142,
    projection: {
      status: { state: 'ready' },
      activeSessionId,
      activeTurnStatus: 'idle',
      sessions: [],
    },
    chat: { error: null, loadingSessionId },
    desktop: {},
    activeApprovals: [],
    recoveredApprovals: [],
    newConversationStartUncertainty: null,
    permissionMode: {},
    activeNewConversationDraft: null,
    composerText: '',
    composerIdentityProjection: {},
    profileContextChips: [],
    handoffAttachmentContextChips: [],
    browserEvidenceChips: [],
    composerCatalog: { slashCommands: [] },
    goalController: { snapshot: null },
    turnQueue: {},
    planSteps: [],
    activityMessages: [],
    draftSubmissionMessages: [],
    newConversationDraftRef: { current: { draft: null } },
  } as unknown as Parameters<typeof renderOriaCoreConversationSurface>[0];
}

describe('Wave 5A cold conversation surface', () => {
  beforeEach(() => {
    installApi();
  });
  afterEach(cleanup);

  it('renders a cold skeleton without the welcome or blocking loading copy and keeps composing available', () => {
    const options = surfaceOptions('wave5a-cold-surface', 'wave5a-cold-surface');
    const setDraft = vi.fn();
    options.setDraft = setDraft;
    const { container, getByRole } = render(renderOriaCoreConversationSurface(options));
    expect(container.querySelector('[data-oria-core-history-skeleton]')).not.toBeNull();
    expect(container.querySelector('[data-oria-core-welcome]')).toBeNull();
    expect(container.textContent).not.toMatch(/Loading conversation/i);
    const fieldset = container.querySelector<HTMLFieldSetElement>('[data-oria-core-composer]')!;
    expect(fieldset.disabled).toBe(false);
    fireEvent.change(getByRole('textbox', { name: 'Conversation draft' }), {
      target: { value: 'Draft while loading' },
    });
    expect(setDraft).toHaveBeenCalledWith('Draft while loading');
  });

  it('does not show a stale skeleton or new-chat welcome for a selected empty session', () => {
    const { container } = render(
      renderOriaCoreConversationSurface(surfaceOptions('old-session', 'selected-session'))
    );
    expect(container.querySelector('[data-oria-core-history-skeleton]')).toBeNull();
    expect(container.querySelector('[data-oria-core-welcome]')).toBeNull();
  });

  it('preserves the welcome for an actual new conversation', () => {
    const { container } = render(renderOriaCoreConversationSurface(surfaceOptions(null, null)));
    expect(container.querySelector('[data-oria-core-history-skeleton]')).toBeNull();
    expect(container.querySelector('[data-oria-core-welcome]')).not.toBeNull();
    expect(container.querySelector('[data-test-conversation-messages]')).toBeNull();
  });

  it('keeps the same message-list instance mounted while changing selected sessions', () => {
    const first = surfaceOptions(null, 'wave5a-surface-A');
    first.activityMessages = [message('Visible A')];
    first.activeSession = {
      id: 'wave5a-surface-A',
      messages: first.activityMessages,
    } as typeof first.activeSession;
    const { container, rerender } = render(renderOriaCoreConversationSurface(first));
    const list = container.querySelector('[data-test-conversation-messages]');
    expect(list?.textContent).toBe('Visible A');
    const second = surfaceOptions(null, 'wave5a-surface-B');
    second.activityMessages = [message('Visible B')];
    second.activeSession = {
      id: 'wave5a-surface-B',
      messages: second.activityMessages,
    } as typeof second.activeSession;
    rerender(renderOriaCoreConversationSurface(second));
    expect(container.querySelector('[data-test-conversation-messages]')).toBe(list);
    expect(list?.textContent).toBe('Visible B');
  });
});

async function importCache() {
  return import('../../src/modules/oria-shell/model/sessionHistoryCache');
}

describe('Wave 5A real session history cache', () => {
  let storage: Storage;
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    storage = memoryStorage();
    vi.stubGlobal('sessionStorage', storage);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('evicts the least recently read session at capacity 30', async () => {
    const cache = await importCache();
    for (let index = 0; index < 30; index++)
      cache.setCachedSessionMessages(`lru-${index}`, [message(`message-${index}`)]);
    expect(cache.getCachedSessionMessages('lru-0')?.[0].content).toBe('message-0');
    cache.setCachedSessionMessages('lru-30', [message('newest')]);
    expect(cache.getCachedSessionMessages('lru-0')).toBeDefined();
    expect(cache.getCachedSessionMessages('lru-1')).toBeUndefined();
    expect(cache.getCachedSessionMessages('lru-30')?.[0].content).toBe('newest');
  });

  it('treats a known empty session as a cache hit and skips it during prewarm', async () => {
    const cache = await importCache();
    cache.setCachedSessionMessages('known-empty', []);
    const fetcher = vi.fn(async (_sessionId: string, _signal: AbortSignal) => [
      message('Fetched cold session'),
    ]);
    const stop = cache.prewarmRecentSessions(['known-empty', 'cold'], fetcher);
    await vi.runAllTimersAsync();
    expect(cache.getCachedSessionMessages('known-empty')).toEqual([]);
    expect(fetcher.mock.calls).toHaveLength(1);
    expect(fetcher.mock.calls[0][0]).toBe('cold');
    expect(cache.getCachedSessionMessages('cold')?.[0].content).toBe('Fetched cold session');
    stop();
  });

  it('does not flush a pending write into a replacement session storage area', async () => {
    const cache = await importCache();
    cache.setCachedSessionMessages('old-session', [message('Private old answer')]);
    const next = memoryStorage();
    vi.stubGlobal('sessionStorage', next);
    await vi.runAllTimersAsync();
    expect(next.length).toBe(0);
    vi.resetModules();
    expect((await importCache()).getCachedSessionMessages('old-session')).toBeUndefined();
  });

  it('restores messages and Date timestamps from its real sessionStorage snapshot after module reload', async () => {
    const cache = await importCache();
    cache.setCachedSessionMessages('reload-session', [message('Reloaded answer')]);
    await vi.runAllTimersAsync();
    expect(storage.length).toBeGreaterThan(0);
    vi.resetModules();
    const restored = (await importCache()).getCachedSessionMessages('reload-session');
    expect(restored?.[0].content).toBe('Reloaded answer');
    expect(restored?.[0].timestamp).toBeInstanceOf(Date);
    expect(restored?.[0].timestamp.toISOString()).toBe('2026-11-30T00:00:00.000Z');
  });

  it('ignores malformed persisted data and remains usable when storage writes exceed quota', async () => {
    const cache = await importCache();
    cache.setCachedSessionMessages('discover-key', [message('valid')]);
    await vi.runAllTimersAsync();
    for (let index = 0; index < storage.length; index++)
      storage.setItem(storage.key(index)!, '{not-json');
    vi.resetModules();
    const reloaded = await importCache();
    expect(reloaded.getCachedSessionMessages('discover-key')).toBeUndefined();
    vi.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    expect(() =>
      reloaded.setCachedSessionMessages('quota-session', [message('Still available')])
    ).not.toThrow();
    await vi.runAllTimersAsync();
    expect(reloaded.getCachedSessionMessages('quota-session')?.[0].content).toBe('Still available');
  });

  it('does not persist a huge inline base64 payload', async () => {
    const cache = await importCache();
    const payload = 'A'.repeat(2_000_000);
    cache.setCachedSessionMessages('large-image', [
      message(`![image](data:image/png;base64,${payload})`),
    ]);
    await vi.runAllTimersAsync();
    const persisted = Array.from({ length: storage.length }, (_, index) =>
      storage.getItem(storage.key(index)!)
    ).join('');
    expect(persisted).not.toContain(payload);
    expect(persisted.length).toBeLessThan(500_000);
    expect(cache.getCachedSessionMessages('large-image')?.[0].content).toHaveLength(
      payload.length + '![image](data:image/png;base64,)'.length
    );
  });

  it('continues serving memory cache when sessionStorage reads are forbidden', async () => {
    vi.spyOn(storage, 'getItem').mockImplementation(() => {
      throw new DOMException('Disabled', 'SecurityError');
    });
    const cache = await importCache();
    expect(cache.getCachedSessionMessages('unreadable')).toBeUndefined();
    expect(() =>
      cache.setCachedSessionMessages('memory-only', [message('Available despite storage')])
    ).not.toThrow();
    await vi.runAllTimersAsync();
    expect(cache.getCachedSessionMessages('memory-only')?.[0].content).toBe(
      'Available despite storage'
    );
  });

  it('schedules eight distinct recent sessions, keeps at most two requests active, and caches their results', async () => {
    const cache = await importCache();
    const pending = Array.from({ length: 8 }, () => deferred<ChatMessage[]>());
    let active = 0;
    let maximumActive = 0;
    const fetcher = vi.fn(async (_id: string, _signal: AbortSignal) => {
      const index = fetcher.mock.calls.length - 1;
      active++;
      maximumActive = Math.max(maximumActive, active);
      const result = await pending[index].promise;
      active--;
      return result;
    });
    const stop = cache.prewarmRecentSessions(
      ['p0', 'p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'],
      fetcher
    );
    expect(fetcher).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (let index = 0; index < 8; index++) {
      pending[index].resolve([message(`warm-${index}`)]);
      await vi.runAllTimersAsync();
    }
    expect(maximumActive).toBe(2);
    expect(fetcher.mock.calls.map(([id]) => id)).toEqual([
      'p0',
      'p1',
      'p2',
      'p3',
      'p4',
      'p5',
      'p6',
      'p7',
    ]);
    expect(cache.getCachedSessionMessages('p7')?.[0].content).toBe('warm-7');
    expect(cache.getCachedSessionMessages('p8')).toBeUndefined();
    stop();
  });

  it('cancels queued work before it starts and prevents an in-flight response writing after cancellation', async () => {
    const cache = await importCache();
    const neverStarted = vi.fn(async () => [message('unused')]);
    cache.prewarmRecentSessions(['cancel-before-start'], neverStarted)();
    await vi.runAllTimersAsync();
    expect(neverStarted).not.toHaveBeenCalled();
    const pending = deferred<ChatMessage[]>();
    const fetcher = vi.fn((_id: string, _signal: AbortSignal) => pending.promise);
    const stop = cache.prewarmRecentSessions(['cancel-running'], fetcher);
    await vi.runAllTimersAsync();
    expect(fetcher).toHaveBeenCalledTimes(1);
    stop();
    expect(fetcher.mock.calls[0][1].aborted).toBe(true);
    pending.resolve([message('Stale cancelled answer')]);
    await vi.runAllTimersAsync();
    expect(cache.getCachedSessionMessages('cancel-running')).toBeUndefined();
  });

  it('leaves old prewarm results and cached answers behind when storage changes', async () => {
    const cache = await importCache();
    const pending = deferred<ChatMessage[]>();
    const fetcher = vi.fn(() => pending.promise);
    cache.setCachedSessionMessages('existing', [message('Previous answer')]);
    const stop = cache.prewarmRecentSessions(['pending'], fetcher);
    await vi.runAllTimersAsync();
    expect(fetcher).toHaveBeenCalledOnce();
    const next = memoryStorage();
    vi.stubGlobal('sessionStorage', next);
    pending.resolve([message('Late old answer')]);
    await vi.runAllTimersAsync();
    expect(cache.getCachedSessionMessages('existing')).toBeUndefined();
    expect(cache.getCachedSessionMessages('pending')).toBeUndefined();
    expect(next.length).toBe(0);
    cache.setCachedSessionMessages('existing', [message('Current answer')]);
    await vi.runAllTimersAsync();
    vi.resetModules();
    const reloaded = await importCache();
    expect(reloaded.getCachedSessionMessages('existing')?.[0].content).toBe('Current answer');
    expect(reloaded.getCachedSessionMessages('pending')).toBeUndefined();
    stop();
  });

  it('keeps a newer explicit cache write when an older prewarm request resolves', async () => {
    const cache = await importCache();
    const pending = deferred<ChatMessage[]>();
    const fetcher = vi.fn((_id: string, _signal: AbortSignal) => pending.promise);
    const stop = cache.prewarmRecentSessions(['write-race'], fetcher);
    await vi.runAllTimersAsync();
    expect(fetcher).toHaveBeenCalledTimes(1);
    cache.setCachedSessionMessages('write-race', [message('Live newest answer')]);
    pending.resolve([message('Old fetched answer')]);
    await vi.runAllTimersAsync();
    expect(cache.getCachedSessionMessages('write-race')?.[0].content).toBe('Live newest answer');
    stop();
  });
});
