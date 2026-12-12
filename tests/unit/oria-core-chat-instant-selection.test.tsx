import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import type {
  OriaCoreHistoryMessageView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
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
    updatedAt: '2026-11-29T00:00:00.000Z',
    pinned: false,
    semanticArchive: null,
  };
}

function installApi() {
  const steer = vi.fn(async () => ({ accepted: true, status: 'queued' }));
  const activateSession = vi.fn(async (_sessionId: string) => undefined);
  const getHistory = vi.fn(async (sessionId: string): Promise<OriaCoreHistoryMessageView[]> => [
    { role: 'user', content: `History ${sessionId}`, rowId: 1 },
  ]);
  vi.stubGlobal('window', {
    location: { search: '' },
    electronAPI: {
      oriaCore: {
        submitPrompt: vi.fn(async () => ({ accepted: true })),
        listProfiles: vi.fn(async () => []),
        listSessions: vi.fn(async (options: { archived?: 'exclude' | 'only' }) =>
          options.archived === 'only' ? [] : ['A', 'B', 'C'].map(session)
        ),
        listProfileHandoffWorkflows: vi.fn(async () => ({
          workflows: [],
          handoffs: [],
          tombstones: [],
        })),
        reconcileProfileHandoffs: vi.fn(async () => ({ repaired: [], recoveryRequired: [] })),
        getStatus: vi.fn(async () => ({
          state: 'ready' as const,
          version: 'fixture-version',
          commit: 'fixture-commit',
        })),
        onEvent: vi.fn(() => vi.fn()),
        onStatus: vi.fn(() => vi.fn()),
        steer,
        activateSession,
        getHistory,
        listApprovals: vi.fn(async () => []),
        activateWorkspace: vi.fn(async () => ({ ok: true as const, cwd: null })),
      },
    },
  });
  return { activateSession, getHistory, steer };
}

describe('Hermes instant historical session selection', () => {
  let renderer: RenderedTree | undefined;
  let chat!: ReturnType<typeof useOriaCoreChat>;

  async function mount() {
    const { useOriaCoreChat } = await import('../../src/modules/oria-shell/hooks/useOriaCoreChat');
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
    // Each case starts with a cold renderer. Idle prewarming and snapshot writes
    // should not race these explicit foreground selections.
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('replaces an in-flight user message when its hydrated row includes attachment data', async () => {
    const api = installApi();
    const history = deferred<OriaCoreHistoryMessageView[]>();
    api.getHistory.mockImplementationOnce(() => history.promise);
    await mount();
    let selection!: ReturnType<typeof chat.activateSession>;
    await act(async () => {
      selection = chat.activateSession('A');
      expect(await chat.submitPrompt('Review this image', ['attachment-id'])).toBe(true);
    });
    const localId = chat.projection.messages.at(-1)?.id;
    expect(localId).toMatch(/^user-/);
    const content = 'Review this image\n\n[Image attached at: /cache/images/oria-1.png]';
    await act(async () => {
      history.resolve([
        { role: 'user', content: 'History A', rowId: 1 },
        { role: 'user', content, rowId: 2 },
      ]);
      await selection;
    });
    expect(chat.projection.messages.map((message) => message.content)).toEqual([
      'History A',
      content,
    ]);
    expect(chat.projection.messages.at(-1)).toMatchObject({ rowId: 2, optimisticUserId: localId });
  });

  it('reconciles a parked prompt only in its own session when the history row arrives later', async () => {
    const api = installApi();
    await mount();
    await act(async () => {
      await chat.activateSession('A');
      expect(await chat.submitPrompt('Review the file')).toBe(true);
    });
    const localId = chat.projection.messages.at(-1)?.id;
    expect(localId).toMatch(/^user-\d+$/);
    api.getHistory.mockImplementation(async (id) => [
      { role: 'user', content: 'History ' + id, rowId: 1 },
      { role: 'user', content: 'Review the file', rowId: 2 },
    ]);
    await act(async () => {
      await chat.activateSession('B');
    });
    expect(chat.projection.messages.at(-1)?.optimisticUserId).toBeUndefined();
    await act(async () => {
      await chat.activateSession('A');
    });
    expect(chat.projection.messages.at(-1)).toMatchObject({ rowId: 2, optimisticUserId: localId });
  });

  it('shows a successful steer immediately and reconciles its typed history row', async () => {
    const api = installApi();
    await mount();
    await act(async () => {
      await chat.activateSession('A');
    });

    api.steer.mockResolvedValueOnce({ accepted: false, status: 'rejected' });
    await act(async () => {
      await chat.steer('Rejected');
    });
    expect(chat.projection.messages.some((message) => message.content === 'Rejected')).toBe(false);
    await act(async () => {
      await chat.steer('Focus on validation');
    });
    expect(chat.projection.messages.at(-1)).toMatchObject({
      role: 'user',
      content: 'Focus on validation',
      midTurnSteer: true,
    });
    await act(async () => {
      await chat.steer('Start with the renderer');
    });
    api.getHistory.mockResolvedValue([
      { role: 'user', content: 'History A', rowId: 1 },
      {
        role: 'user',
        content:
          '[OUT-OF-BAND USER MESSAGE — fixture]\nFocus on validation\nStart with the renderer\n[/OUT-OF-BAND USER MESSAGE]',
        display_kind: 'steer',
        rowId: 2,
      },
    ]);
    await act(async () => {
      await chat.activateSession('B');
    });
    await act(async () => {
      await chat.activateSession('A');
    });
    expect(chat.projection.messages.filter((message) => message.midTurnSteer)).toEqual([
      expect.objectContaining({
        content: 'Focus on validation\nStart with the renderer',
        rowId: 2,
      }),
    ]);
  });

  it('selects an uncached session and clears the previous conversation before IPC resolves', async () => {
    const api = installApi();
    await mount();
    await act(async () => {
      await chat.activateSession('A');
    });
    const receiveEvent = vi.mocked(window.electronAPI.oriaCore.onEvent).mock.calls[0][0];
    act(() =>
      receiveEvent({
        ownerId: 1,
        session_id: 'A',
        type: 'thinking.delta',
        payload: { text: 'Old live reasoning' },
        receivedAt: Date.now(),
      })
    );
    const activation = deferred<void>();
    const history = deferred<OriaCoreHistoryMessageView[]>();
    api.activateSession.mockImplementationOnce(() => activation.promise);
    api.getHistory.mockImplementationOnce(() => history.promise);
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('B');
    });

    expect(chat.projection.activeSessionId).toBe('B');
    expect(chat.projection.messages).toEqual([]);
    expect(chat.projection.streamingText).toBe('');
    expect(chat.projection.thinkingText).toBe('');
    expect(chat.projection.thinkingStartedAt).toBeNull();
    expect(chat.projection.turnSegments).toEqual([]);
    expect(chat.projection.tools).toEqual([]);
    expect(chat.projection.pendingPrompt).toBeNull();
    expect(chat.projection.activeTurnStatus).toBe('idle');
    expect(chat.hasMoreMessages).toBe(false);
    expect(chat.queueOwner?.sessionId).toBe('B');

    await act(async () => {
      activation.resolve();
      history.resolve([{ role: 'user', content: 'Fresh B', rowId: 2 }]);
      expect(await selection).toEqual({ status: 'success' });
    });
    expect(chat.projection.messages.map((message) => message.content)).toEqual(['Fresh B']);
  });

  it('renders cached history and tools immediately, then quietly reconciles fresh history', async () => {
    const api = installApi();
    api.getHistory.mockImplementation(async (sessionId) =>
      sessionId === 'A'
        ? [
            { role: 'user', content: 'Cached A', rowId: 1 },
            {
              role: 'tool',
              tool_call_id: 'cached-read',
              toolName: 'read_file',
              toolArgs: { path: 'a.ts' },
              content: 'Cached file content',
            },
            { role: 'assistant', content: 'Cached answer', rowId: 3 },
          ]
        : [{ role: 'user', content: 'History B', rowId: 1 }]
    );
    await mount();
    await act(async () => {
      await chat.activateSession('A');
      await chat.activateSession('B');
    });
    const activation = deferred<void>();
    const history = deferred<OriaCoreHistoryMessageView[]>();
    api.activateSession.mockImplementationOnce(() => activation.promise);
    api.getHistory.mockImplementationOnce(() => history.promise);
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('A', { preserveInFlight: true });
    });

    expect(chat.projection.activeSessionId).toBe('A');
    expect(chat.projection.messages.map((message) => message.content)).toEqual([
      'Cached A',
      'Cached answer',
    ]);
    expect(chat.projection.tools[0]).toMatchObject({
      id: 'cached-read',
      name: 'read_file',
      result: 'Cached file content',
    });
    await act(async () => {
      history.resolve([{ role: 'assistant', content: 'Fresh answer', rowId: 4 }]);
      await Promise.resolve();
    });
    expect(chat.projection.messages[0]?.content).toBe('Cached A');
    await act(async () => {
      activation.resolve();
      await selection;
    });
    expect(chat.projection.activeSessionId).toBe('A');
    expect(chat.projection.messages.map((message) => message.content)).toEqual(['Fresh answer']);
  });

  it('joins repeated clicks on a hydrating session without cancelling its original intent', async () => {
    const api = installApi();
    const activation = deferred<void>();
    api.activateSession.mockImplementation(() => activation.promise);
    await mount();
    let first!: ReturnType<typeof chat.activateSession>;
    let repeated!: ReturnType<typeof chat.activateSession>;
    act(() => {
      first = chat.activateSession('A');
      repeated = chat.activateSession('A');
    });

    expect(repeated).toBe(first);
    expect(api.activateSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      activation.resolve();
      expect(await first).toEqual({ status: 'success' });
      expect(await repeated).toEqual({ status: 'success' });
    });
    expect(chat.projection.messages[0]?.content).toBe('History A');
  });

  it('optimistically selects a clicked session already hydrating from a deep link', async () => {
    const api = installApi();
    window.location.search = '?sessionId=A';
    const activation = deferred<void>();
    api.activateSession.mockImplementationOnce(() => activation.promise);
    await mount();
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('A');
    });

    expect(chat.projection.activeSessionId).toBe('A');
    expect(api.activateSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      activation.resolve();
      expect(await selection).toEqual({ status: 'success' });
    });
    expect(chat.projection.messages[0]?.content).toBe('History A');
  });

  it.each(['buffered', 'during hydration'])(
    'keeps a %s clarification request visible after history reconciliation',
    async (timing) => {
      const api = installApi();
      const activation = deferred<void>();
      api.activateSession.mockImplementationOnce(() => activation.promise);
      await mount();
      const receiveEvent = vi.mocked(window.electronAPI.oriaCore.onEvent).mock.calls[0][0];
      const request = {
        ownerId: 1,
        session_id: 'A',
        type: 'clarify.request',
        payload: { request_id: 'clarify-A', question: 'Which file?' },
        receivedAt: Date.now(),
      };
      if (timing === 'buffered') act(() => receiveEvent(request));
      let selection!: ReturnType<typeof chat.activateSession>;
      act(() => {
        selection = chat.activateSession('A');
      });
      if (timing === 'during hydration') act(() => receiveEvent(request));
      expect(chat.projection.pendingPrompt?.requestId).toBe('clarify-A');
      await act(async () => {
        activation.resolve();
        await selection;
      });

      expect(chat.projection.pendingPrompt?.requestId).toBe('clarify-A');
      expect(chat.projection.messages[0]?.content).toBe('History A');
    }
  );

  it('keeps an already hydrated active session intact on repeated clicks', async () => {
    const api = installApi();
    await mount();
    await act(async () => {
      await chat.activateSession('A');
    });
    const messages = chat.projection.messages;
    await act(async () => {
      expect(await chat.activateSession('A')).toEqual({ status: 'success' });
    });

    expect(api.activateSession).toHaveBeenCalledTimes(1);
    expect(api.getHistory).toHaveBeenCalledTimes(1);
    expect(chat.projection.messages).toBe(messages);
  });

  it('treats reselecting the active session after a newer creation intent as a new selection', async () => {
    installApi();
    await mount();
    await act(async () => {
      await chat.activateSession('A');
    });
    const creationIntent = chat.beginSessionCreationIntent();
    expect(chat.isSessionCreationIntentCurrent(creationIntent)).toBe(true);
    await act(async () => {
      await chat.activateSession('A');
    });

    expect(chat.isSessionCreationIntentCurrent(creationIntent)).toBe(false);
    expect(chat.projection.activeSessionId).toBe('A');
  });

  it('restarts a pending session selection if a different user intent already invalidated it', async () => {
    const api = installApi();
    const activation = deferred<void>();
    api.activateSession.mockImplementationOnce(() => activation.promise);
    await mount();
    let first!: ReturnType<typeof chat.activateSession>;
    act(() => {
      first = chat.activateSession('A');
    });
    const creationIntent = chat.beginSessionCreationIntent();
    let repeated!: ReturnType<typeof chat.activateSession>;
    act(() => {
      repeated = chat.activateSession('A');
    });

    expect(repeated).not.toBe(first);
    expect(chat.isSessionCreationIntentCurrent(creationIntent)).toBe(false);
    await act(async () => {
      expect(await repeated).toEqual({ status: 'success' });
      activation.resolve();
      expect(await first).toEqual({ status: 'stale' });
    });
    expect(chat.projection.messages[0]?.content).toBe('History A');
  });

  it('waits for activation ownership before calling getHistoryWindow', async () => {
    const api = installApi();
    const activation = deferred<void>();
    api.activateSession.mockImplementation(() => activation.promise);
    const getHistoryWindow = vi.fn(async () => ({
      messages: [{ role: 'user' as const, content: 'Window A', rowId: 20 }],
      previousCursor: 20,
    }));
    Object.assign(window.electronAPI.oriaCore, { getHistoryWindow });
    await mount();
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('A');
    });

    expect(getHistoryWindow).not.toHaveBeenCalled();
    expect(chat.projection.messages).toEqual([]);
    await act(async () => {
      activation.resolve();
      await selection;
    });
    expect(getHistoryWindow).toHaveBeenCalledWith({ sessionId: 'A' });
    expect(chat.projection.messages[0]?.content).toBe('Window A');
    expect(chat.hasMoreMessages).toBe(true);
    expect(api.getHistory).not.toHaveBeenCalled();
  });

  it('keeps the cached pagination cursor after loading older messages and switching away', async () => {
    const api = installApi();
    const getHistoryWindow = vi.fn(async (input: { sessionId: string; beforeRowId?: number }) => ({
      messages: [
        {
          role: 'user' as const,
          content: input.beforeRowId ? 'Older A' : `Window ${input.sessionId}`,
          rowId: input.beforeRowId ? 10 : 20,
        },
      ],
      previousCursor: input.beforeRowId ? null : 20,
    }));
    Object.assign(window.electronAPI.oriaCore, { getHistoryWindow });
    await mount();
    await act(async () => {
      await chat.activateSession('A');
      expect(await chat.loadMoreMessages()).toBe(true);
    });
    expect(chat.hasMoreMessages).toBe(false);
    await act(async () => {
      await chat.activateSession('B');
    });
    const activation = deferred<void>();
    api.activateSession.mockImplementationOnce(() => activation.promise);
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('A');
    });

    expect(chat.projection.messages.map((message) => message.content)).toEqual([
      'Older A',
      'Window A',
    ]);
    expect(chat.hasMoreMessages).toBe(false);
    await act(async () => {
      expect(await chat.loadMoreMessages()).toBe(false);
      activation.resolve();
      await selection;
    });
  });

  it('ignores stale history after a newer optimistic selection finishes', async () => {
    const api = installApi();
    const historyB = deferred<OriaCoreHistoryMessageView[]>();
    api.getHistory.mockImplementation(async (sessionId) =>
      sessionId === 'B'
        ? historyB.promise
        : [{ role: 'user', content: `History ${sessionId}`, rowId: 1 }]
    );
    await mount();
    let selectionB!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selectionB = chat.activateSession('B');
    });
    await act(async () => {
      await chat.activateSession('C');
    });
    await act(async () => {
      historyB.resolve([{ role: 'user', content: 'Stale B', rowId: 2 }]);
      expect(await selectionB).toEqual({ status: 'stale' });
    });

    expect(chat.projection.activeSessionId).toBe('C');
    expect(chat.projection.messages[0]?.content).toBe('History C');
    expect(chat.error).toBeNull();
  });

  it('allows retrying a selected session after its first history request fails', async () => {
    const api = installApi();
    api.getHistory.mockRejectedValueOnce(new Error('History unavailable'));
    await mount();
    await act(async () => {
      expect(await chat.activateSession('A')).toEqual({
        status: 'error',
        message: 'History unavailable',
      });
    });
    expect(chat.projection.activeSessionId).toBe('A');
    expect(chat.error).toBe('History unavailable');
    await act(async () => {
      expect(await chat.activateSession('A')).toEqual({ status: 'success' });
    });

    expect(chat.projection.messages[0]?.content).toBe('History A');
    expect(chat.error).toBeNull();
  });
});
