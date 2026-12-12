import { createElement } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import type { useOriaCoreShellActivity } from '../../src/modules/oria-shell/hooks/useOriaCoreShellActivity';
import type {
  OriaCoreHistoryMessageView,
  OriaCoreHostEventView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';

function session(sessionId: string, running = false): OriaCoreSessionView {
  return {
    sessionId,
    storedSessionId: `stored-${sessionId}`,
    parentSessionId: null,
    title: sessionId,
    workspaceKind: 'projectless',
    projectId: null,
    cwd: null,
    profile: null,
    updatedAt: '2026-12-07T00:00:00.000Z',
    pinned: false,
    semanticArchive: null,
    running,
  };
}

function installApi(summaryRunning: boolean) {
  let receive: (event: OriaCoreHostEventView) => void;
  let frame = 0;
  const getHistory = vi.fn(async (sessionId: string): Promise<OriaCoreHistoryMessageView[]> => [
    { role: 'user', content: `History ${sessionId}`, rowId: 1 },
  ]);
  const interrupt = vi.fn(async () => ({}));
  const listSessions = vi.fn(async ({ archived }: { archived: string }) =>
    archived === 'only' ? [] : [session('A', summaryRunning), session('B')]
  );
  vi.stubGlobal('window', {
    location: { search: '' },
    electronAPI: {
      oriaCore: {
        listProfiles: vi.fn(async () => []),
        listSessions,
        listProfileHandoffWorkflows: vi.fn(async () => ({
          workflows: [],
          handoffs: [],
          tombstones: [],
        })),
        reconcileProfileHandoffs: vi.fn(async () => ({})),
        getStatus: vi.fn(async () => ({ state: 'ready', version: 'test', commit: 'test' })),
        onEvent: vi.fn((callback: typeof receive) => {
          receive = callback;
          return vi.fn();
        }),
        onStatus: vi.fn(() => vi.fn()),
        activateSession: vi.fn(async () => undefined),
        getHistory,
        interrupt,
        listApprovals: vi.fn(async () => []),
      },
    },
  });
  return {
    getHistory,
    interrupt,
    listSessions,
    emit(type: string, payload: Record<string, unknown> = {}) {
      receive({ type, payload, session_id: 'A', ownerId: 1, receivedAt: Date.now() + frame++ });
    },
  };
}

describe('Workbench live run persistence', () => {
  let renderer: RenderedTree | undefined;
  let chat: ReturnType<typeof useOriaCoreChat>;
  let activity: ReturnType<typeof useOriaCoreShellActivity>;

  async function mount(summaryRunning = false) {
    const api = installApi(summaryRunning);
    const { useOriaCoreChat } = await import('../../src/modules/oria-shell/hooks/useOriaCoreChat');
    const { useOriaCoreShellActivity } =
      await import('../../src/modules/oria-shell/hooks/useOriaCoreShellActivity');
    function Harness() {
      chat = useOriaCoreChat();
      activity = useOriaCoreShellActivity(chat.projection, undefined, null);
      return null;
    }
    await act(async () => {
      renderer = create(createElement(Harness));
    });
    expect(chat.sessionsAreAuthoritative).toBe(true);
    return api;
  }

  async function select(sessionId: string) {
    await act(async () => {
      expect(await chat.activateSession(sessionId)).toEqual({ status: 'success' });
    });
  }

  beforeEach(() => {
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

  it('reduces background frames and restores the ordered live turn on selection', async () => {
    const { emit } = await mount();
    await select('A');
    const thinkingStartedAt = Date.now();
    act(() => {
      emit('message.start');
      emit('message.delta', { text: 'I will inspect the files.' });
    });
    await select('B');
    act(() => {
      emit('message.interim', { text: 'I will inspect the files.' });
      emit('tool.start', { tool_id: 'read', name: 'read_file' });
      emit('tool.progress', { tool_id: 'read', preview: 'reading' });
      emit('tool.complete', { tool_id: 'read', result: 'file contents' });
      emit('thinking.delta', { text: 'Reviewing ' });
      emit('reasoning.delta', { text: 'the result' });
      emit('message.delta', { text: 'I will inspect the files.' });
      emit('message.delta', { text: '\nThe file contains' });
    });

    expect(chat.projection.messages.map(({ content }) => content)).toEqual(['History B']);
    expect(chat.projection.turnSegments).toEqual([]);
    expect(activity.isResponding).toBe(false);
    expect(activity.taskStatusBySessionId.A).toBe('running');

    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('A');
    });
    expect(chat.projection).toMatchObject({
      activeSessionId: 'A',
      activeTurnStatus: 'running',
      streamingText: '\nThe file contains',
      assistantStreamAccum: 'I will inspect the files.\nThe file contains',
      sealedStreamOffset: 'I will inspect the files.'.length,
      streamSegmentId: 1,
      interimBoundaryPending: true,
      thinkingText: 'Reviewing the result',
      thinkingStartedAt,
      tools: [expect.objectContaining({ id: 'read', status: 'complete', result: 'file contents' })],
      turnSegments: [
        expect.objectContaining({ kind: 'text', interim: true }),
        expect.objectContaining({ kind: 'tools', toolIds: ['read'] }),
        expect.objectContaining({ kind: 'thinking', text: 'Reviewing the result' }),
        expect.objectContaining({ kind: 'text', text: '\nThe file contains' }),
      ],
    });
    expect(chat.projection.messages).toContainEqual(
      expect.objectContaining({ interim: true, content: 'I will inspect the files.' })
    );
    await act(async () => {
      await selection;
    });
    act(() => {
      emit('message.complete');
      emit('turn.start');
      emit('tool.progress', { tool_id: 'read', preview: 'late progress' });
      emit('tool.complete', { tool_id: 'read', result: 'late result' });
    });
    expect(chat.projection.activeTurnStatus).toBe('running');
    expect(chat.projection.turnSegments).toEqual([]);
  });

  it('merges a history request that completes during a live turn', async () => {
    const { emit, getHistory } = await mount(true);
    let resolveHistory!: (messages: OriaCoreHistoryMessageView[]) => void;
    getHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        })
    );
    let selection!: ReturnType<typeof chat.activateSession>;
    await act(async () => {
      selection = chat.activateSession('A');
    });
    expect(chat.projection.activeTurnStatus).toBe('running');
    act(() => {
      emit('tool.start', { tool_id: 'read', name: 'read_file' });
      emit('thinking.delta', { text: 'Live reasoning' });
      emit('message.delta', { text: 'Live reply' });
    });
    const { tools, turnSegments } = chat.projection;
    await act(async () => {
      resolveHistory([{ role: 'user', content: 'Durable history A', rowId: 17 }]);
      await selection;
    });

    expect(chat.projection.messages).toContainEqual(expect.objectContaining({ rowId: 17 }));
    expect(chat.projection).toMatchObject({
      activeTurnStatus: 'running',
      streamingText: 'Live reply',
      thinkingText: 'Live reasoning',
      tools,
      turnSegments,
    });
  });

  it('keeps Stop available between frames when returning to a running session', async () => {
    const { interrupt } = await mount(true);
    await select('A');
    await select('B');
    expect(activity.taskStatusBySessionId.A).toBe('running');
    let selection!: ReturnType<typeof chat.activateSession>;
    act(() => {
      selection = chat.activateSession('A');
    });
    expect(chat.projection).toMatchObject({ streamingText: '', thinkingText: '', tools: [] });
    expect(activity.isResponding).toBe(true);
    await act(async () => {
      await selection;
      await chat.interrupt();
    });
    expect(activity.isResponding).toBe(true);
    expect(interrupt).toHaveBeenCalledWith('A');
    act(() => chat.enterNewConversationDraft());
    expect(activity.taskStatusBySessionId.A).toBe('running');
    await select('A');
    expect(activity.isResponding).toBe(true);
  });

  it('keeps a terminal frame authoritative over a session-list request already in flight', async () => {
    const { emit, listSessions } = await mount(true);
    await select('B');
    let resolveList!: (sessions: OriaCoreSessionView[]) => void;
    listSessions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        })
    );
    let refresh!: ReturnType<typeof chat.reloadSessions>;
    await act(async () => {
      refresh = chat.reloadSessions();
    });
    act(() => emit('message.complete', { text: 'Done' }));
    await act(async () => {
      resolveList([session('A', true), session('B')]);
      await refresh;
    });
    expect(activity.taskStatusBySessionId.A).not.toBe('running');
    await select('A');
    expect(activity.isResponding).toBe(false);
  });

  it.each(['message.complete', 'turn.complete', 'turn.completed', 'error'])(
    'clears the background running badge and live state on %s',
    async (terminalEvent) => {
      const { emit } = await mount(true);
      await select('B');
      act(() => {
        emit('thinking.delta', { text: 'Background reasoning' });
        emit('tool.start', { tool_id: 'read', name: 'read_file' });
        emit('message.delta', { text: 'Settled reply' });
        emit(terminalEvent);
      });

      expect(activity.taskStatusBySessionId.A).not.toBe('running');
      expect(activity.isResponding).toBe(false);
      await select('A');
      expect(activity.isResponding).toBe(false);
      expect(chat.projection.turnSegments).toEqual([]);
      expect(chat.projection.messages).toContainEqual(
        expect.objectContaining({
          role: 'assistant',
          content: 'Settled reply',
        })
      );
    }
  );
});
