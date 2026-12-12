import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotActivityPopover, BotTurnProcessRow } from '../../src/modules/bot-shell';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { useBotShell } from '../../src/modules/bot-shell/hooks/useBotShell';
import { projectBotHistory } from '../../src/modules/bot-shell/model/botProjection';
import {
  readBotRuntimePersistence,
  resetBotRuntimePersistence,
} from '../../src/modules/bot-shell/model/botRuntimePersistence';
import type {
  BotOriaCoreApi,
  BotHistoryMessage,
  BotHostEvent,
  BotMessage,
  BotSession,
} from '../../src/modules/bot-shell/model/types';

type History = Awaited<ReturnType<BotOriaCoreApi['getHistory']>>;
let listeners: Set<(event: BotHostEvent) => void>;
let api: BotOriaCoreApi;

const session: BotSession = {
  sessionId: 'a',
  storedSessionId: 'a',
  profile: 'alpha',
  title: 'Bot Chat',
  updatedAt: '2026-11-30T00:00:00Z',
  parentSessionId: null,
  pinned: false,
  source: 'desktop',
  archived: false,
  semanticArchive: null,
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function emit(type: string, payload: Record<string, unknown> = {}) {
  act(() => {
    for (const listener of listeners)
      listener({ type, session_id: 'a', payload, receivedAt: Date.now(), ownerId: 1 });
  });
}

async function mountHook() {
  const view = renderHook(() => useBotShell('en'));
  await waitFor(() => expect(view.result.current.activeSessionId).toBe('a'));
  await waitFor(() => expect(view.result.current.thread.loaded).toBe(true));
  return view;
}

beforeEach(() => {
  resetBotRuntimePersistence();
  localStorage.removeItem('new-cc-bot-panels:v1');
  listeners = new Set();
  api = {
    listProfiles: vi.fn(async () => ['alpha']),
    getProfileCatalog: vi.fn(async () => ({
      activeProfile: null,
      profiles: [
        {
          name: 'Alpha',
          profile: 'alpha',
          isDefault: false,
          path: '',
          gatewayRunning: false,
          model: null,
          provider: null,
          skillCount: 0,
          description: '',
          descriptionAuto: false,
        },
      ],
    })),
    listSessions: vi.fn(async () => [session]),
    activateSession: vi.fn(async () => {}),
    getHistory: vi.fn(async () => []),
    createSession: vi.fn(async () => session),
    submitPrompt: vi.fn(async () => ({ accepted: true as const })),
    onEvent: vi.fn((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore: api },
  });
});

afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  vi.restoreAllMocks();
});

describe('Track 14A authoritative Bot timeline', () => {
  it('replaces settled interim and final event messages with the newer durable U → F snapshot', async () => {
    const history = deferred<History>();
    api.getHistory = vi.fn(() => history.promise);
    const { result } = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(api.getHistory).toHaveBeenCalledWith('a'));

    emit('message.start', { turn_id: 'settled-turn', segment: 0 });
    emit('message.interim', { turn_id: 'settled-turn', segment: 0, text: 'I' });
    emit('message.complete', { turn_id: 'settled-turn', segment: 1, text: 'F' });
    await act(async () =>
      history.resolve([
        { role: 'user', content: 'U', rowId: 1 },
        { role: 'assistant', content: 'F', rowId: 2 },
      ])
    );

    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(result.current.thread.messages.map((message) => message.text)).toEqual(['U', 'F']);
    expect(result.current.thread.running).toBe(false);
  });

  it('refreshes settled event messages instead of appending stale interim text after the durable final', async () => {
    api.getHistory = vi.fn(async () => [{ role: 'user', content: 'U', rowId: 1 }]);
    const { result } = await mountHook();
    api.getHistory = vi.fn(async () => [
      { role: 'user', content: 'U', rowId: 1 },
      { role: 'assistant', content: 'F', rowId: 2 },
    ]);

    emit('message.start', { turn_id: 'settled-turn', segment: 0 });
    emit('message.interim', { turn_id: 'settled-turn', segment: 0, text: 'I' });
    emit('message.complete', { turn_id: 'settled-turn', segment: 1, text: 'F' });

    await waitFor(() => expect(api.getHistory).toHaveBeenCalledWith('a'));
    await waitFor(() =>
      expect(result.current.thread.messages.map((message) => message.text)).toEqual(['U', 'F'])
    );
  });

  it.each(['已完成，结果如下', '已完成'])(
    'keeps a newer active 已完成 turn distinct from an older history reply %s',
    async (historicText) => {
      const history = deferred<History>();
      api.getHistory = vi.fn(() => history.promise);
      const { result } = renderHook(() => useBotShell('en'));
      await waitFor(() => expect(api.getHistory).toHaveBeenCalledWith('a'));
      emit('message.start', { turn_id: 'new-turn', segment: 0 });
      emit('message.interim', { turn_id: 'new-turn', segment: 0, text: '已完成' });
      await act(async () =>
        history.resolve([
          {
            role: 'assistant',
            content: historicText,
            rowId: 1,
            turnId: 'old-turn',
            segment: 0,
          },
        ])
      );

      await waitFor(() => expect(result.current.thread.loaded).toBe(true));
      expect(result.current.thread.messages.map((message) => message.text)).toEqual([
        historicText,
        '已完成',
      ]);
      expect(result.current.thread.running).toBe(true);
    }
  );

  it('preserves a newer turn that races an already loaded conversation refresh', async () => {
    api.getHistory = vi.fn(async () => [
      { role: 'assistant', content: '已完成，结果如下', rowId: 1, turnId: 'old-turn' },
    ]);
    const { result } = await mountHook();
    const refresh = deferred<History>();
    api.getHistory = vi.fn(() => refresh.promise);
    emit('background.complete', { task_id: 'old-task' });
    await waitFor(() => expect(api.getHistory).toHaveBeenCalledWith('a'));
    emit('message.start', { turn_id: 'new-turn', segment: 0 });
    emit('message.interim', { turn_id: 'new-turn', segment: 0, text: '已完成' });
    await act(async () =>
      refresh.resolve([
        { role: 'assistant', content: '已完成，结果如下', rowId: 1, turnId: 'old-turn' },
      ])
    );

    expect(result.current.thread.messages.map((message) => message.text)).toEqual([
      '已完成，结果如下',
      '已完成',
    ]);
    expect(result.current.thread.running).toBe(true);
  });

  it('absorbs an exact replay of an active segment when history carries its message identity', async () => {
    const history = deferred<History>();
    api.getHistory = vi.fn(() => history.promise);
    const { result } = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(api.getHistory).toHaveBeenCalledWith('a'));
    emit('message.start', { turn_id: 'same-turn', segment: 0 });
    emit('message.interim', {
      turn_id: 'same-turn',
      segment: 0,
      message_uid: 'same-message',
      text: '已完成',
    });
    await act(async () =>
      history.resolve([
        {
          role: 'assistant',
          content: '已完成',
          rowId: 1,
          messageUid: 'same-message',
          turnId: 'same-turn',
          segment: 0,
        },
      ])
    );

    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(result.current.thread.messages.map((message) => message.text)).toEqual(['已完成']);
  });
});

describe('Track 14A live message identity', () => {
  it.each([false, true])(
    'routes late tools to history without reopening the turn (sequenced: %s)',
    async (sequenced) => {
      api.getHistory = vi.fn(async () => [
        {
          role: 'assistant' as const,
          rowId: 1,
          turnId: 'old',
          content: 'Previous',
          toolCalls: [{ id: 'old-write', name: 'write_file', status: 'complete' }],
        },
      ]);
      const { result } = await mountHook();
      let seq = 0;
      const send = (type: string, payload: Record<string, unknown>) =>
        act(() => {
          const event = {
            type,
            session_id: 'a',
            ownerId: 1,
            receivedAt: Date.now(),
            payload,
            ...(sequenced ? { seq: ++seq, replay_epoch: 4 } : {}),
          };
          listeners.forEach((listener) => listener(event));
        });
      await act(async () => send('message.start', { turn_id: 'new' }));
      send('message.delta', { turn_id: 'new', offset: 0, text: 'Today' });
      send('tool.start', { turn_id: 'new', tool_id: 'live', name: 'read_file' });
      send('tool.complete', {
        turn_id: 'old',
        tool_id: 'old-write',
        name: 'write_file',
        summary: 'Old receipt',
        args: { path: '/demo/previous.md' },
      });
      for (const type of [
        'message.start',
        'tool.start',
        'tool.progress',
        'reasoning.delta',
        'message.delta',
        'message.interim',
        'turn.failed',
        'message.complete',
      ]) {
        send(type, { turn_id: 'old', text: 'Wrong', tool_id: 'old-write' });
      }
      send('message.delta', { turn_id: 'new', offset: 5, text: ' only' });
      expect(result.current.thread).toMatchObject({
        running: true,
        draft: 'Today only',
        draftTurnId: 'new',
        activeToolIds: ['live'],
        draftToolSteps: [{ id: 'live', status: 'running' }],
        draftArtifactPaths: [],
        error: null,
        messages: [
          {
            text: 'Previous',
            turnId: 'old',
            toolSteps: [{ id: 'old-write', summary: 'Old receipt' }],
            artifactPaths: ['/demo/previous.md'],
          },
        ],
      });
      expect(result.current.thread.draftReasoning).toBeUndefined();
    }
  );

  it('keeps a settled failure idle after a replayed tool update', async () => {
    api.getHistory = vi.fn(async () => [
      {
        role: 'assistant' as const,
        rowId: 1,
        turnId: 'old',
        content: 'Failed',
        toolCalls: [{ id: 'read', name: 'read_file', status: 'error' }],
      },
    ]);
    const { result } = await mountHook();
    emit('tool.complete', {
      turn_id: 'old',
      tool_id: 'read',
      is_error: true,
      summary: 'Missing file',
    });
    emit('tool.progress', { tool_id: 'read' });
    expect(result.current.thread).toMatchObject({
      running: false,
      draft: '',
      messages: [
        { text: 'Failed', toolSteps: [{ id: 'read', status: 'error', summary: 'Missing file' }] },
      ],
    });
    expect(result.current.thread.draftToolSteps?.length ?? 0).toBe(0);
  });

  it('keeps the replay cursor through unmount and remount', async () => {
    const view = await mountHook();
    function send(seq: number, text: string) {
      act(() =>
        listeners.forEach((listener) =>
          listener({
            session_id: 'a',
            type: 'message.delta',
            payload: { text, turn_id: 'live' },
            receivedAt: Date.now(),
            ownerId: 1,
            ...{ seq, replay_epoch: 2 },
          })
        )
      );
    }
    send(1, 'A');
    view.unmount();
    send(1, 'bad');
    send(2, 'B');
    const { result } = await mountHook();
    send(2, 'bad');
    send(3, 'C');
    expect(result.current.thread.draft).toBe('ABC');
  });

  it('deduplicates replayed and overlapping message.delta ranges using UTF-16 offsets', async () => {
    const { result } = await mountHook();
    await act(async () => emit('message.start', { turn_id: 'turn', segment: 0 }));
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 0, text: '😀ab' });
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 0, text: '😀ab' });
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 2, text: 'abcd' });

    expect(result.current.thread.draft).toBe('😀abcd');
  });

  it('waits for missing UTF-16 ranges before showing future delta chunks', async () => {
    const { result } = await mountHook();
    await act(async () => emit('message.start', { turn_id: 'turn', segment: 0 }));
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 3, text: 'bcd' });
    expect(result.current.thread.draft).toBe('');
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 0, text: '😀a' });
    expect(result.current.thread.draft).toBe('😀abcd');
  });

  it('upserts interim messages by turn and segment while ignoring duplicate event replay', async () => {
    const { result } = await mountHook();
    await act(async () => emit('message.start', { turn_id: 'turn', segment: 0 }));
    emit('message.interim', { turn_id: 'turn', segment: 0, text: 'Draft' });
    emit('message.interim', { turn_id: 'turn', segment: 0, text: 'Draft' });
    emit('message.interim', { turn_id: 'turn', segment: 0, text: 'Revised' });
    emit('message.interim', { turn_id: 'turn', segment: 1, text: 'Next segment' });
    emit('message.interim', { turn_id: 'turn', segment: 1, text: 'Next segment' });

    expect(result.current.thread.messages.map((message) => message.text)).toEqual([
      'Revised',
      'Next segment',
    ]);
  });

  it('does not clear a draft when a message.start for the same turn is replayed', async () => {
    const { result } = await mountHook();
    await act(async () => emit('message.start', { turn_id: 'turn', segment: 0 }));
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 0, text: 'Live' });
    await act(async () => emit('message.start', { turn_id: 'turn', segment: 0 }));
    expect(result.current.thread.draft).toBe('Live');
    await act(async () => emit('message.start', { turn_id: 'next-turn', segment: 0 }));
    emit('message.delta', { turn_id: 'next-turn', segment: 0, offset: 0, text: 'New' });
    expect(result.current.thread.draft).toBe('New');
  });

  it('keeps the newer segment draft intact when an older interim is replayed', async () => {
    const { result } = await mountHook();
    await act(async () => emit('message.start', { turn_id: 'turn', segment: 0 }));
    emit('message.interim', { turn_id: 'turn', segment: 0, text: 'Checking.' });
    emit('message.delta', { turn_id: 'turn', segment: 1, offset: 0, text: 'New' });
    emit('message.interim', { turn_id: 'turn', segment: 0, text: 'Checking.' });
    emit('message.delta', { turn_id: 'turn', segment: 1, offset: 3, text: ' result' });

    expect(result.current.thread.draft).toBe('New result');
    expect(result.current.thread.messages.map((message) => message.text)).toEqual(['Checking.']);
    expect(result.current.thread.running).toBe(true);
  });
});

describe('Track 14A mounted turn process preservation', () => {
  it('keeps native reasoning and completed live tools on the final message and its authoritative durable replacement', async () => {
    api.getHistory = vi.fn(async () => [{ role: 'user', rowId: 1, content: 'Check the result' }]);
    const { result } = await mountHook();
    const history = deferred<History>();
    api.getHistory = vi.fn(() => history.promise);
    emit('message.start', { turn_id: 'turn', segment: 0 });
    emit('reasoning.available', { text: 'Compare the saved result with the request.' });
    emit('tool.start', { tool_id: 'read-1', name: 'read_file' });
    emit('tool.complete', { tool_id: 'read-1', name: 'read_file', summary: 'Read the result.' });
    emit('message.complete', {
      turn_id: 'turn',
      segment: 0,
      message_uid: 'final-message',
      text: 'Result ready',
    });

    expect(result.current.thread.messages).toHaveLength(2);
    expect(result.current.thread.messages[1]).toMatchObject({
      text: 'Result ready',
      reasoning: 'Compare the saved result with the request.',
      toolSteps: [
        { id: 'read-1', name: 'read_file', status: 'complete', summary: 'Read the result.' },
      ],
    });
    await waitFor(() => expect(api.getHistory).toHaveBeenCalledWith('a'));
    await act(async () =>
      history.resolve([
        { role: 'user', rowId: 1, content: 'Check the result' },
        {
          role: 'assistant',
          rowId: 2,
          messageUid: 'final-message',
          content: 'Result ready (saved)',
        },
      ])
    );

    expect(result.current.thread.messages.map((message) => message.text)).toEqual([
      'Check the result',
      'Result ready (saved)',
    ]);
    expect(result.current.thread.messages[1]).toMatchObject({
      id: 'history:2',
      messageUid: 'final-message',
      reasoning: 'Compare the saved result with the request.',
      toolSteps: [
        { id: 'read-1', name: 'read_file', status: 'complete', summary: 'Read the result.' },
      ],
    });
    expect(result.current.thread.running).toBe(false);
  });

  it('retains newly arrived process metadata when identical interim and completion text settle during a pending history read', async () => {
    const history = deferred<History>();
    api.getHistory = vi.fn(() => history.promise);
    const { result } = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(api.getHistory).toHaveBeenCalledWith('a'));
    emit('message.start', { turn_id: 'turn', segment: 0 });
    emit('message.interim', {
      turn_id: 'turn',
      segment: 0,
      message_uid: 'final-message',
      text: 'Done',
    });
    emit('reasoning.delta', { text: 'Verify the final file.' });
    emit('tool.start', { tool_id: 'verify-1', name: 'read_file' });
    emit('tool.complete', { tool_id: 'verify-1', name: 'read_file', summary: 'Verified.' });
    emit('message.complete', {
      turn_id: 'turn',
      segment: 0,
      message_uid: 'final-message',
      text: 'Done',
    });

    expect(result.current.thread.messages).toHaveLength(1);
    expect(result.current.thread.messages[0]).toMatchObject({
      text: 'Done',
      reasoning: 'Verify the final file.',
      toolSteps: [{ id: 'verify-1', name: 'read_file', status: 'complete', summary: 'Verified.' }],
    });
    await act(async () =>
      history.resolve([
        { role: 'assistant', rowId: 1, content: 'Done', messageUid: 'final-message' },
      ])
    );

    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(result.current.thread.messages).toHaveLength(1);
    expect(result.current.thread.messages[0]).toMatchObject({
      id: 'history:1',
      text: 'Done',
      reasoning: 'Verify the final file.',
      toolSteps: [{ id: 'verify-1', name: 'read_file', status: 'complete', summary: 'Verified.' }],
    });
    expect(result.current.thread.running).toBe(false);
  });
});

describe('Track 14A task completion receipts', () => {
  it.each(['background.complete', 'subagent.complete'])(
    '%s updates persistent recovery progress and refreshes without injecting a digest bubble',
    async (type) => {
      const view = await mountHook();
      const initialRefreshes = vi.mocked(api.listSessions).mock.calls.length;
      emit('message.start', { turn_id: 'turn', segment: 0 });
      emit('tool.complete', {
        tool_id: 'dispatch',
        name: 'delegate_task',
        result: { status: 'dispatched', delegation_id: 'batch', subagent_ids: ['worker'] },
      });
      await act(async () =>
        emit(type, {
          task_id: 'worker',
          subagent_id: 'worker',
          delegation_id: 'batch',
          status: 'completed',
          text: 'Worker report',
          summary: 'Worker report',
        })
      );

      expect(view.result.current.thread.messages).toEqual([]);
      expect(
        view.result.current.thread.messages.some((message) => message.id.startsWith('completion:'))
      ).toBe(false);
      expect(view.result.current.taskRecoveries).toEqual([
        expect.objectContaining({ status: 'recovered', result: 'Worker report' }),
      ]);
      await waitFor(() =>
        expect(vi.mocked(api.listSessions).mock.calls.length).toBeGreaterThan(initialRefreshes)
      );
      expect(readBotRuntimePersistence().a.interactiveState.tasks[0].value.status).toBe(
        'recovered'
      );

      view.unmount();
      const restored = await mountHook();
      expect(restored.result.current.taskRecoveries).toEqual([
        expect.objectContaining({ status: 'recovered', result: 'Worker report' }),
      ]);
      expect(restored.result.current.thread.messages).toEqual([]);
    }
  );
});

describe('Track 14A history metadata', () => {
  it('preserves message identity, absorption and turn process metadata while filtering callback envelopes', () => {
    const history: BotHistoryMessage[] = [
      { role: 'user', rowId: 1, content: 'Check the result' },
      {
        role: 'user',
        rowId: 2,
        content: '[IMPORTANT: Background process job completed]\nInternal callback',
      },
      { role: 'user', rowId: 3, content: 'Opaque callback', display_kind: 'process_complete' },
      {
        role: 'assistant',
        rowId: 4,
        content: 'Checked',
        messageUid: 'final-message',
        absorbedMessageUids: ['interim-message'],
        turnId: 'turn',
        segment: 1,
        reasoning: 'Compare the output with the requested result.',
        toolCalls: [{ id: 'read-1', function: { name: 'read_file', arguments: '{}' } }],
      },
      {
        role: 'tool',
        rowId: 5,
        content: 'Loaded',
        toolId: 'read-1',
        toolName: 'read_file',
        toolStatus: 'complete',
      },
    ];

    const messages = projectBotHistory(history);
    expect(messages.map((message) => message.text)).toEqual(['Check the result', 'Checked']);
    expect(messages[1]).toMatchObject({
      messageUid: 'final-message',
      absorbedMessageUids: ['interim-message'],
      turnId: 'turn',
      segment: 1,
      reasoning: 'Compare the output with the requested result.',
      toolSteps: [{ id: 'read-1', name: 'read_file', status: 'complete' }],
    });
  });
});

describe('Track 14A exported turn process and activity controls', () => {
  it('starts the exported turn process row collapsed and expands its reasoning and tool details on click', () => {
    const message: BotMessage = {
      id: 'history:4',
      role: 'assistant',
      text: 'Checked',
      reasoning: 'Compare the output with the requested result.',
      toolSteps: [
        { id: 'read-1', name: 'read_file', status: 'complete', summary: 'Read the saved result.' },
      ],
    };
    render(<BotTurnProcessRow message={message} language="en" />);
    const toggle = screen.getByRole('button', { expanded: false });
    expect(screen.queryByText('Compare the output with the requested result.')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Tool calls' })).toBeNull();

    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Compare the output with the requested result.')).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: 'Tool calls' })).getByText('Read file')
    ).toBeTruthy();
    expect(screen.getByText('Read the saved result.')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByText('Compare the output with the requested result.')).toBeNull();
  });

  it('hides the exported activity control for an empty Bot and opens active entries before expandable recovered results', () => {
    const task: BotTaskRecord = {
      id: 'live-ledger-task',
      botId: 'alpha',
      title: 'Live background task',
      prompt: 'Check the files',
      tier: 'long',
      backend: 'oriaCore',
      status: 'running',
      budget: { maxDurationMs: 60000, maxRetries: 1, checkpointIntervalMs: 10000 },
      createdAt: 1,
      updatedAt: 1,
      retryCount: 0,
      approvals: [],
      tokenUsage: { input: 0, output: 0, total: 0 },
      eventSeq: 0,
    };
    const view = render(<BotActivityPopover language="en" />);
    expect(screen.queryByRole('button')).toBeNull();
    view.rerender(
      <BotActivityPopover
        language="en"
        delegations={[
          {
            id: 'recovered',
            sessionId: 'a',
            target: 'Recovered reviewer',
            summary: 'Review finished',
            status: 'recovered',
            result: 'The review found no errors.',
          },
          {
            id: 'live',
            sessionId: 'a',
            target: 'Working researcher',
            summary: 'Research in progress',
            status: 'running',
          },
        ]}
        tasks={[task]}
      />
    );
    const toggle = screen.getByRole('button', { name: /Activity/, expanded: false });
    expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
    fireEvent.click(toggle);
    const dialog = screen.getByRole('dialog', { name: 'Activity' });
    const rows = within(dialog).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('summary')?.textContent)).toEqual([
      'Working researcherRunning',
      'Live background taskRunning',
      'Recovered reviewerRecovered',
    ]);
    const recoveredDetails = within(dialog).getByText('Recovered reviewer').closest('details')!;
    expect(recoveredDetails.open).toBe(false);
    fireEvent.click(recoveredDetails.querySelector('summary')!);
    expect(recoveredDetails.open).toBe(true);
    expect(within(recoveredDetails).getByText('The review found no errors.')).toBeTruthy();
  });
});
