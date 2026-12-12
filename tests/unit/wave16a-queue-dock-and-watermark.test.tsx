import { botShellPromptWithContext } from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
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
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import {
  BotConversationPane,
  botComposerDrafts,
  botComposerQueues,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import { useBotShell } from '../../src/modules/bot-shell/hooks/useBotShell';
import { BotQueueDock } from '../../src/modules/bot-shell/components/BotQueueDock';
import {
  clearBotQueue,
  enqueueBotMessage,
  popNextQueuedBotMessage,
  removeQueuedBotMessage,
  takeQueuedBotMessage,
  type BotQueueState,
} from '../../src/modules/bot-shell/model/botQueueState';
import {
  persistBotRuntimeInteractive,
  resetBotRuntimePersistence,
} from '../../src/modules/bot-shell/model/botRuntimePersistence';
import { emptyBotInteractiveRuntime } from '../../src/modules/bot-shell/model/botInteractiveCards';
import type {
  BotOriaCoreApi,
  BotHostEvent,
  BotSession,
} from '../../src/modules/bot-shell/model/types';

const queueSession: BotSession = {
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
let queueApi: BotOriaCoreApi;
let queueListeners: Set<(event: BotHostEvent) => void>;

function emitQueueEvent(type: string, payload: Record<string, unknown> = {}) {
  act(() => {
    for (const listener of queueListeners)
      listener({ type, session_id: 'a', payload, receivedAt: Date.now(), ownerId: 1 });
  });
}

beforeEach(() => {
  resetBotRuntimePersistence();
  localStorage.removeItem('new-cc-bot-panels:v1');
  botComposerDrafts.clear();
  botComposerQueues.clear();
  queueListeners = new Set();
  queueApi = {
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
    listSessions: vi.fn(async () => [queueSession]),
    activateSession: vi.fn(async () => {}),
    getHistory: vi.fn(async () => []),
    createSession: vi.fn(async () => queueSession),
    submitPrompt: vi.fn(async () => ({ accepted: true as const })),
    interrupt: vi.fn(async () => ({ accepted: true as const, status: 'interrupted' as const })),
    onEvent: vi.fn((listener) => {
      queueListeners.add(listener);
      return () => queueListeners.delete(listener);
    }),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore: queueApi },
  });
});

afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  botComposerDrafts.clear();
  botComposerQueues.clear();
  vi.restoreAllMocks();
});

describe('Track 16A follow-up queue', () => {
  it('queues editable follow-ups beside Stop, edits/removes them, and dispatches one per completed turn', async () => {
    const view = render(<BotShell language="en" />);
    const input = (await screen.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: 'Initial request' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(queueApi.submitPrompt).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input.value).toBe(''));
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(input.disabled).toBe(false);

    fireEvent.change(input, { target: { value: 'Follow-up one' } });
    expect(screen.getByRole('button', { name: 'Queue' })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    const dock = view.container.querySelector('[data-bot-queue-dock]') as HTMLElement;
    expect(dock).toBeTruthy();
    expect(within(dock).getByText('Queued · 1')).toBeTruthy();
    expect(input.value).toBe('');
    expect(queueApi.submitPrompt).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dock).getByRole('button', { name: /Edit/ }));
    expect(input.value).toBe('Follow-up one');
    expect(view.container.querySelector('[data-bot-queue-dock]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    fireEvent.change(input, { target: { value: 'Remove this' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const rows = view.container.querySelectorAll('[data-bot-queue-item]');
    expect(rows).toHaveLength(2);
    fireEvent.click(within(rows[1] as HTMLElement).getByRole('button', { name: /^Remove:/ }));
    fireEvent.change(input, { target: { value: 'Follow-up two' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(view.container.querySelectorAll('[data-bot-queue-item]')).toHaveLength(2);

    emitQueueEvent('message.complete', { text: 'Initial answer' });
    await waitFor(() => expect(queueApi.submitPrompt).toHaveBeenCalledTimes(2));
    expect(queueApi.submitPrompt).toHaveBeenLastCalledWith({
      submissionId: expect.any(String),
      sessionId: 'a',
      text: botShellPromptWithContext('Follow-up one', 'alpha', true, []),
    });
    expect(view.container.querySelectorAll('[data-bot-queue-item]')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    emitQueueEvent('message.complete', { text: 'Follow-up answer' });
    await waitFor(() => expect(queueApi.submitPrompt).toHaveBeenCalledTimes(3));
    expect(queueApi.submitPrompt).toHaveBeenLastCalledWith({
      submissionId: expect.any(String),
      sessionId: 'a',
      text: botShellPromptWithContext('Follow-up two', 'alpha', true, []),
    });
    expect(view.container.querySelector('[data-bot-queue-dock]')).toBeNull();
  });

  it('keeps queued items isolated during Bot switches and waits for thread/approval gates', async () => {
    const hook = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(hook.result.current.thread.loaded).toBe(true));
    const send = vi.fn(async () => true);
    const pane = (
      running: boolean,
      botId = 'alpha',
      threadRunning = running,
      approvals = false
    ) => (
      <BotConversationPane
        language="en"
        controller={{
          ...hook.result.current,
          selectedBot: { ...hook.result.current.selectedBot!, id: botId },
          activeSessionId: botId === 'alpha' ? 'a' : 'b',
          running,
          thread: { ...hook.result.current.thread, running: threadRunning },
          pendingApprovals: approvals
            ? [
                {
                  id: 'approval',
                  sessionId: 'a',
                  toolName: 'terminal',
                  summary: 'echo test',
                },
              ]
            : [],
          sendPrompt: send,
        }}
      />
    );
    const view = render(pane(true));
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'Only Alpha' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(view.container.querySelector('[data-bot-queue-dock]')).toBeTruthy();
    view.rerender(pane(false, 'beta'));
    expect(view.container.querySelector('[data-bot-queue-dock]')).toBeNull();
    expect(send).not.toHaveBeenCalled();
    view.rerender(pane(false, 'alpha', true));
    expect(send).not.toHaveBeenCalled();
    view.rerender(pane(false, 'alpha', false, true));
    expect(send).not.toHaveBeenCalled();
    persistBotRuntimeInteractive('a', {
      ...emptyBotInteractiveRuntime(),
      pendingPrompt: {
        kind: 'clarify',
        sessionId: 'a',
        requestId: 'question',
        payload: { question: 'Choose an option', choices: ['One'] },
      },
    });
    view.rerender(pane(false));
    expect(send).not.toHaveBeenCalled();
    persistBotRuntimeInteractive('a', emptyBotInteractiveRuntime());
    view.rerender(pane(false));
    await waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith('Only Alpha'));
    view.rerender(pane(false));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('retains the owning Bot queue when the shell remounts the pane on selection', async () => {
    const catalog = await queueApi.getProfileCatalog!();
    queueApi.getProfileCatalog = vi.fn(async () => ({
      ...catalog,
      profiles: [...catalog.profiles, { ...catalog.profiles[0], name: 'Beta', profile: 'beta' }],
    }));
    queueApi.listSessions = vi.fn(async () => [
      queueSession,
      {
        ...queueSession,
        sessionId: 'b',
        storedSessionId: 'b',
        profile: 'beta',
      },
    ]);
    const view = render(<BotShell language="en" />);
    const input = await screen.findByRole('textbox', { name: 'Message' });
    await waitFor(() => expect((input as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(input, { target: { value: 'Initial request' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(queueApi.submitPrompt).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
    fireEvent.change(input, { target: { value: 'Remember Alpha' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Beta' }));
    await waitFor(() =>
      expect(
        (screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).disabled
      ).toBe(false)
    );
    expect(view.container.querySelector('[data-bot-queue-dock]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Alpha' }));
    expect(await screen.findByText('Remember Alpha')).toBeTruthy();
    emitQueueEvent('message.complete', { text: 'Initial answer' });
    await waitFor(() =>
      expect(queueApi.submitPrompt).toHaveBeenLastCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: botShellPromptWithContext('Remember Alpha', 'alpha', true, []),
      })
    );
  });

  it('retains a rejected auto-dispatch without retrying it or sending the next item', async () => {
    let reject!: (error: Error) => void;
    const rejected = new Promise<never>((_, fail) => {
      reject = fail;
    });
    queueApi.submitPrompt = vi
      .fn()
      .mockResolvedValueOnce({ accepted: true })
      .mockImplementationOnce(() => rejected)
      .mockResolvedValue({ accepted: true });
    const view = render(<BotShell language="en" />);
    const input = (await screen.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: 'Initial request' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(queueApi.submitPrompt).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input.value).toBe(''));
    for (const text of ['Retry this later', 'Wait behind it']) {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.keyDown(input, { key: 'Enter' });
    }
    emitQueueEvent('message.complete', { text: 'Initial answer' });
    await waitFor(() => expect(queueApi.submitPrompt).toHaveBeenCalledTimes(2));
    await act(async () => reject(new Error('Dispatch rejected')));
    await waitFor(() =>
      expect(view.container.querySelectorAll('[data-bot-queue-item]')).toHaveLength(2)
    );
    expect(queueApi.submitPrompt).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Retry this later')).toBeTruthy();
  });

  it('retains overflow text in the composer and clears only the active Bot queue', async () => {
    const hook = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(hook.result.current.thread.loaded).toBe(true));
    const view = render(
      <BotConversationPane
        language="en"
        controller={{
          ...hook.result.current,
          running: true,
          thread: { ...hook.result.current.thread, running: true },
        }}
      />
    );
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    for (let index = 0; index < 21; index++) {
      fireEvent.change(input, { target: { value: `Follow-up ${index}` } });
      fireEvent.keyDown(input, { key: 'Enter' });
    }
    expect(view.container.querySelectorAll('[data-bot-queue-item]')).toHaveLength(20);
    expect(input.value).toBe('Follow-up 20');
    expect((screen.getByRole('button', { name: 'Queue' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(view.container.querySelector('[data-bot-queue-dock]')).toBeNull();
    expect(input.value).toBe('Follow-up 20');
    expect(queueApi.submitPrompt).not.toHaveBeenCalled();
  });
});

describe('Track 16A bounded queue state', () => {
  it('bounds each Bot independently, rejects blank text, and takes FIFO items without mutating snapshots', () => {
    let state: BotQueueState = Object.freeze({});
    expect(enqueueBotMessage(state, 'alpha', { id: 'empty', text: '  ', createdAt: 1 })).toBe(
      state
    );
    for (let index = 0; index < 21; index++)
      state = enqueueBotMessage(state, 'alpha', {
        id: String(index),
        text: `Message ${index}`,
        createdAt: index,
      });
    expect(state.alpha).toHaveLength(20);
    expect(state.alpha[19].text).toBe('Message 19');
    state = enqueueBotMessage(state, 'beta', { id: 'other', text: 'Other Bot', createdAt: 1 });
    const snapshot = state;
    const taken = takeQueuedBotMessage(state, 'alpha', '4');
    expect(taken.message?.text).toBe('Message 4');
    expect(snapshot.alpha).toHaveLength(20);
    expect(taken.state.alpha).toHaveLength(19);
    const next = popNextQueuedBotMessage(taken.state, 'alpha');
    expect(next.message?.text).toBe('Message 0');
    const cleared = clearBotQueue(removeQueuedBotMessage(next.state, 'alpha', '1'), 'alpha');
    expect(cleared.alpha).toBeUndefined();
    expect(cleared.beta).toEqual([{ id: 'other', text: 'Other Bot', createdAt: 1 }]);
    expect(popNextQueuedBotMessage(cleared, 'alpha').message).toBeUndefined();
    expect(takeQueuedBotMessage(cleared, 'alpha', 'missing').state).toBe(cleared);
  });

  it.each([
    {
      language: 'en' as const,
      heading: 'Queued · 1',
      edit: 'Edit: Draft',
      remove: 'Remove: Draft',
      clear: 'Clear',
    },
    {
      language: 'zh' as const,
      heading: '待发队列 · 1',
      edit: '编辑: Draft',
      remove: '移除: Draft',
      clear: '清空',
    },
  ])(
    'localizes dock actions for $language and hides an empty queue',
    ({ language, heading, edit, remove, clear }) => {
      const onEdit = vi.fn();
      const onRemove = vi.fn();
      const onClear = vi.fn();
      const props = { language, onEdit, onRemove, onClear };
      const view = render(
        <BotQueueDock {...props} items={[{ id: 'draft', text: 'Draft', createdAt: 1 }]} />
      );
      expect(screen.getByText(heading)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: edit }));
      expect(onEdit).toHaveBeenCalledWith('draft');
      fireEvent.click(screen.getByRole('button', { name: remove }));
      expect(onRemove).toHaveBeenCalledWith('draft');
      fireEvent.click(screen.getByRole('button', { name: clear }));
      expect(onClear).toHaveBeenCalledOnce();
      view.rerender(<BotQueueDock {...props} items={[]} />);
      expect(view.container.querySelector('[data-bot-queue-dock]')).toBeNull();
    }
  );
});

type History = Awaited<ReturnType<BotOriaCoreApi['getHistory']>>;
type Routines = Awaited<ReturnType<NonNullable<BotOriaCoreApi['listHubCronJobs']>>>;
const session = (id: string, profile: string): BotSession => ({
  sessionId: id,
  storedSessionId: id,
  profile,
  title: 'Bot Chat',
  updatedAt: id === 'a' ? '2026-11-30T01:00:00Z' : '2026-11-30T00:00:00Z',
  parentSessionId: null,
  pinned: false,
  source: 'desktop',
  archived: false,
  semanticArchive: null,
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const history = (text: string): History => [{ role: 'assistant', content: text, rowId: 1 }];
const routines = (name: string): Routines => [{ id: name, name } as Routines[number]];

describe('Track 16A monotonic snapshot watermarks', () => {
  let listeners: Set<(event: BotHostEvent) => void>;
  let api: BotOriaCoreApi;
  const emit = (type: string, payload: Record<string, unknown> = {}, id = 'a') =>
    act(() => {
      for (const listener of listeners)
        listener({ type, session_id: id, payload, receivedAt: Date.now(), ownerId: 1 });
    });
  const mount = async () => {
    const view = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(view.result.current.activeSessionId).toBe('a'));
    await waitFor(() => expect(view.result.current.thread.loaded).toBe(true));
    return view;
  };
  beforeEach(() => {
    resetBotRuntimePersistence();
    localStorage.removeItem('new-cc-bot-panels:v1');
    listeners = new Set();
    api = {
      listProfiles: vi.fn(async () => ['alpha', 'beta']),
      getProfileCatalog: vi.fn(async () => ({
        activeProfile: null,
        profiles: ['alpha', 'beta'].map((profile) => ({
          profile,
          name: profile,
          isDefault: false,
          path: '',
          gatewayRunning: false,
          model: null,
          provider: null,
          skillCount: 0,
          description: '',
          descriptionAuto: false,
        })),
      })),
      listSessions: vi.fn(async () => [session('a', 'alpha'), session('b', 'beta')]),
      activateSession: vi.fn(async () => {}),
      getHistory: vi.fn(async (id) => history(`base ${id}`)),
      listHubCronJobs: vi.fn(async () => []),
      createSession: vi.fn(async () => session('a', 'alpha')),
      submitPrompt: vi.fn(async () => ({ accepted: true as const })),
      onEvent: vi.fn((listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
    };
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { oriaCore: api } });
  });
  afterEach(() => {
    cleanup();
    resetBotRuntimePersistence();
    vi.restoreAllMocks();
  });

  it('keeps the newer same-session snapshot when an older request resolves last', async () => {
    const { result } = await mount();
    const older = deferred<History>();
    const newer = deferred<History>();
    api.getHistory = vi
      .fn()
      .mockImplementationOnce(() => older.promise)
      .mockImplementation(() => newer.promise);
    emit('background.complete', { task_id: 'one' });
    await waitFor(() => expect(api.getHistory).toHaveBeenCalledTimes(1));
    emit('background.complete', { task_id: 'two' });
    await waitFor(() => expect(api.getHistory).toHaveBeenCalledTimes(2));
    await act(async () => newer.resolve(history('newer snapshot')));
    expect(result.current.thread.messages.map((message) => message.text)).toEqual([
      'newer snapshot',
    ]);
    await act(async () => older.resolve(history('older snapshot')));
    expect(result.current.thread.messages.map((message) => message.text)).toEqual([
      'newer snapshot',
    ]);
    expect(api.getHistory).toHaveBeenCalledTimes(2);
  });

  it('does not publish a snapshot invalidated by a newer live turn after that turn settles', async () => {
    const { result } = await mount();
    const older = deferred<History>();
    const newer = deferred<History>();
    api.getHistory = vi
      .fn()
      .mockImplementationOnce(() => older.promise)
      .mockImplementation(() => newer.promise);
    emit('background.complete', { task_id: 'old-task' });
    await waitFor(() => expect(api.getHistory).toHaveBeenCalledTimes(1));
    emit('message.start', { turn_id: 'new-turn', segment: 0 });
    emit('message.complete', { turn_id: 'new-turn', segment: 0, text: 'live final' });
    await act(async () => older.resolve(history('stale from before new turn')));
    expect(result.current.thread.messages.map((message) => message.text)).toEqual([
      'base a',
      'live final',
    ]);
    await act(async () => newer.resolve(history('durable new turn')));
    expect(result.current.thread.messages.map((message) => message.text)).toEqual([
      'durable new turn',
    ]);
  });

  it.each(['fulfilled', 'rejected'] as const)(
    'ignores %s hydration cleanup after switching away and back to the same session',
    async (outcome) => {
      const older = deferred<History>();
      const newer = deferred<History>();
      let alphaReads = 0;
      api.getHistory = vi.fn((id) =>
        id === 'a'
          ? ++alphaReads === 1
            ? older.promise
            : newer.promise
          : Promise.resolve(history('beta snapshot'))
      );
      const { result } = renderHook(() => useBotShell('en'));
      await waitFor(() => expect(alphaReads).toBe(1));
      act(() => result.current.selectProfile('beta'));
      await waitFor(() => expect(result.current.thread.messages[0]?.text).toBe('beta snapshot'));
      act(() => result.current.selectProfile('alpha'));
      await waitFor(() => expect(alphaReads).toBe(2));
      await act(async () =>
        outcome === 'fulfilled'
          ? older.resolve(history('stale alpha'))
          : older.reject(new Error('stale hydration error'))
      );
      expect(result.current.activeSessionId).toBe('a');
      expect(result.current.thread.loading).toBe(true);
      expect(result.current.thread.loaded).toBe(false);
      expect(result.current.thread.error).toBeNull();
      await act(async () => newer.resolve(history('current alpha')));
      expect(result.current.thread.messages.map((message) => message.text)).toEqual([
        'current alpha',
      ]);
      expect(result.current.thread.loading).toBe(false);
      expect(alphaReads).toBe(2);
    }
  );

  it('keeps newer hydration behind the original pending session ownership claim', async () => {
    const claim = deferred<void>();
    api.activateSession = vi.fn(() => claim.promise);
    const { result } = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(result.current.activeSessionId).toBe('a'));
    emit('message.start', { turn_id: 'new-turn', segment: 0 });
    emit('message.complete', { turn_id: 'new-turn', segment: 0, text: 'live final' });
    expect(api.getHistory).not.toHaveBeenCalled();
    await act(async () => claim.resolve());
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(api.activateSession).toHaveBeenCalledTimes(1);
    expect(api.getHistory).toHaveBeenCalledTimes(1);
  });

  it('keeps newer profile info when an invalidated request settles last', async () => {
    const older = deferred<Routines>();
    const newer = deferred<Routines>();
    let alphaReads = 0;
    api.listHubCronJobs = vi.fn(({ profile }) =>
      profile === 'alpha'
        ? ++alphaReads === 1
          ? older.promise
          : newer.promise
        : Promise.resolve([])
    );
    const { result } = await mount();
    await waitFor(() => expect(alphaReads).toBe(1));
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(alphaReads).toBe(2));
    await act(async () => newer.resolve(routines('new routine')));
    expect(result.current.info.routines?.map((routine) => routine.name)).toEqual(['new routine']);
    await act(async () => older.resolve(routines('old routine')));
    expect(result.current.info.routines?.map((routine) => routine.name)).toEqual(['new routine']);
  });

  it('invalidates profile info when a newer live turn starts', async () => {
    const older = deferred<Routines>();
    const newer = deferred<Routines>();
    let alphaReads = 0;
    api.listHubCronJobs = vi.fn(({ profile }) =>
      profile === 'alpha'
        ? ++alphaReads === 1
          ? older.promise
          : newer.promise
        : Promise.resolve([])
    );
    const { result } = await mount();
    await waitFor(() => expect(alphaReads).toBe(1));
    emit('message.start', { turn_id: 'new-turn', segment: 0 });
    await waitFor(() => expect(alphaReads).toBe(2));
    await act(async () => newer.resolve(routines('new turn routine')));
    await act(async () => older.reject(new Error('stale info error')));
    expect(result.current.info.routines?.map((routine) => routine.name)).toEqual([
      'new turn routine',
    ]);
    expect(result.current.info.errors).toEqual({});
    expect(result.current.info.loading).toBe(false);
  });

  it('refreshes switched-away profile info without changing the selected Bot info', async () => {
    const older = deferred<Routines>();
    const newer = deferred<Routines>();
    let alphaReads = 0;
    api.listHubCronJobs = vi.fn(({ profile }) =>
      profile === 'alpha'
        ? ++alphaReads === 1
          ? older.promise
          : newer.promise
        : Promise.resolve(routines('beta routine'))
    );
    const { result } = await mount();
    act(() => result.current.selectProfile('beta'));
    await waitFor(() => expect(result.current.info.routines?.[0]?.name).toBe('beta routine'));
    // Profile info is eagerly cached across navigation; refresh explicitly invalidates it.
    await act(async () => result.current.refresh());
    await waitFor(() => expect(alphaReads).toBe(2));
    await act(async () => newer.resolve(routines('current alpha routine')));
    await act(async () => older.resolve(routines('stale alpha routine')));
    expect(result.current.info.routines?.[0]?.name).toBe('beta routine');
    act(() => result.current.selectProfile('alpha'));
    expect(result.current.info.routines?.[0]?.name).toBe('current alpha routine');
  });
});
