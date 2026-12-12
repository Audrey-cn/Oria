import { botShellPromptWithContext } from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { useBotShell } from '../../src/modules/bot-shell/hooks/useBotShell';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import {
  BotConversationPane,
  botComposerDrafts,
  botComposerQueues,
} from '../../src/modules/bot-shell/components/BotConversationPane';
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

describe('Gentle follow-up queue', () => {
  async function startTurn() {
    const view = render(<BotShell language="en" />);
    const input = (await screen.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: 'First turn' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(queueApi.submitPrompt).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input.value).toBe(''));
    return { view, input };
  }

  it('queues Enter and Queue during a turn without sending immediately', async () => {
    const { view, input } = await startTurn();
    fireEvent.change(input, { target: { value: 'Follow-up one' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'Follow-up two' } });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Steer' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    const bar = view.container.querySelector('.bot-queued-pill-bar');
    expect(bar?.textContent).toContain('Queued for next turn');
    expect(bar?.textContent).toContain('Follow-up one');
    expect(bar?.textContent).toContain('Follow-up two');
    expect(input.value).toBe('');
    expect(queueApi.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it.each(['metaKey', 'ctrlKey'] as const)('steers directly with %s+Enter', async (modifier) => {
    const hook = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(hook.result.current.thread.loaded).toBe(true));
    const sendPrompt = vi.fn(async () => true);
    render(
      <BotConversationPane
        language="en"
        controller={{ ...hook.result.current, running: true, sendPrompt }}
      />
    );
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'Redirect this turn' } });
    fireEvent.keyDown(input, { key: 'Enter', [modifier]: true });
    expect(sendPrompt).toHaveBeenCalledExactlyOnceWith('Redirect this turn', []);
    expect(screen.queryByText('Queued for next turn')).toBeNull();
    await waitFor(() => expect(input).toHaveProperty('value', ''));
  });

  it('removes a queued follow-up', async () => {
    const { view, input } = await startTurn();
    fireEvent.change(input, { target: { value: 'Remove me' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove: Remove me' }));
    expect(view.container.querySelector('.bot-queued-pill-bar')).toBeNull();
  });

  it('keeps each Bot queue separate when switching conversations', async () => {
    const hook = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(hook.result.current.thread.loaded).toBe(true));
    const send = vi.fn(async () => true);
    const pane = (id: string, running: boolean) => (
      <BotConversationPane
        language="en"
        controller={{
          ...hook.result.current,
          selectedBot: { ...hook.result.current.selectedBot!, id },
          activeSessionId: id === 'alpha' ? 'a' : 'b',
          running,
          thread: { ...hook.result.current.thread, running },
          sendPrompt: send,
        }}
      />
    );
    const view = render(pane('alpha', true));
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'Alpha only' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    view.rerender(pane('beta', false));
    expect(view.container.querySelector('.bot-queued-pill-bar')).toBeNull();
    expect(send).not.toHaveBeenCalled();
    view.rerender(pane('alpha', false));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledWith('Alpha only');
  });

  it('dispatches follow-ups in FIFO order as turns finish', async () => {
    const { input } = await startTurn();
    for (const text of ['One', 'Two']) {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.keyDown(input, { key: 'Enter' });
    }
    emitQueueEvent('message.complete', { text: 'Answer' });
    await waitFor(() => expect(queueApi.submitPrompt).toHaveBeenCalledTimes(2));
    expect(queueApi.submitPrompt).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: botShellPromptWithContext('One', 'alpha', true, []) })
    );
    emitQueueEvent('message.complete', { text: 'Answer one' });
    await waitFor(() => expect(queueApi.submitPrompt).toHaveBeenCalledTimes(3));
    expect(queueApi.submitPrompt).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: botShellPromptWithContext('Two', 'alpha', true, []) })
    );
  });
});
