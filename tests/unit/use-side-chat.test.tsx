import '@testing-library/jest-dom/vitest';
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
import { SideChatPanel } from '../../src/widgets/side-chat';
import { useSideChat } from '../../src/modules/chat-shell/hooks/useSideChat';
import { useAppStore } from '../../src/stores/useAppStore';

const options = {
  parentSessionId: 'parent-a',
  parentTitle: 'Main task',
  parentMessages: [],
  language: 'en' as const,
};

function setupOriaCore() {
  const listeners = new Set<(event: PublicOriaCoreHostEvent) => void>();
  let nextSession = 0;
  const oriaCore = {
    createSession: vi.fn(async () => ({ sessionId: `real-side-${++nextSession}` })),
    closeSession: vi.fn(async (_sessionId: string) => {}),
    submitPrompt: vi.fn(async (_input: { sessionId: string; text: string }) => ({
      accepted: true,
    })),
    respond: vi.fn(async (_input: unknown) => {}),
    respondApproval: vi.fn(async (_input: unknown) => ({ resolved: 1, choice: 'once' })),
    onEvent: vi.fn((listener: (event: PublicOriaCoreHostEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  const agent = { sendMessage: vi.fn() };
  vi.stubGlobal('electronAPI', { oriaCore, agent });
  return {
    oriaCore,
    agent,
    listeners,
    emit(type: string, payload: unknown = {}, session_id = 'real-side-1') {
      act(() => {
        for (const listener of listeners) {
          listener({ ownerId: 1, receivedAt: Date.now(), type, payload, session_id });
        }
      });
    },
  };
}

async function startSend(result: { current: ReturnType<typeof useSideChat> }, text = 'Why?') {
  act(() => result.current.setInput(text));
  let send!: Promise<void>;
  await act(async () => {
    send = result.current.send();
  });
  return { send };
}

afterEach(() => {
  cleanup();
  localStorage.removeItem('oria:side-chat-history:v1');
  useAppStore.getState().updateSettings({ skillCreationMode: 'auto' });
  vi.unstubAllGlobals();
});

describe('useSideChat Hermes replies', () => {
  it.each(['auto', 'curated'] as const)(
    'uses a real %s session, streams its reply, and reuses it after completion',
    async (mode) => {
      useAppStore.getState().updateSettings({ skillCreationMode: mode });
      const api = setupOriaCore();
      const { result } = renderHook(() => useSideChat(options));
      const first = await startSend(result);
      expect(api.oriaCore.createSession).toHaveBeenCalledOnce();
      expect(api.oriaCore.createSession).toHaveBeenCalledWith({
        title: 'Side chat: Main task',
        workspaceKind: 'projectless',
        workbenchStyle: true,
        ...(mode === 'curated' ? { skillCreationMode: 'curated' } : {}),
      });
      expect(api.oriaCore.submitPrompt).toHaveBeenCalledWith({
        sessionId: 'real-side-1',
        text: expect.stringContaining('Side conversation question:\nWhy?'),
      });
      expect(api.agent.sendMessage).not.toHaveBeenCalled();
      expect(result.current.isResponding).toBe(true);
      expect(result.current.messages).toHaveLength(1);
      api.emit('message.delta', { text: 'wrong' }, 'parent-a');
      expect(result.current.streamingText).toBe('');
      api.emit('message.delta', { text: 'Actual ' });
      api.emit('message.delta', { text: 'answer' });
      expect(result.current.streamingText).toBe('Actual answer');
      api.emit('message.complete', { text: 'Actual answer.' });
      await act(async () => {
        await first.send;
      });
      expect(result.current.messages.map((message) => message.content)).toEqual([
        'Why?',
        'Actual answer.',
      ]);
      expect(result.current.isResponding).toBe(false);
      expect(result.current.streamingText).toBe('');
      expect(api.listeners.size).toBe(0);
      const second = await startSend(result, 'And then?');
      api.emit('message.complete', { rendered: 'Next answer' });
      await act(async () => {
        await second.send;
      });
      expect(api.oriaCore.createSession).toHaveBeenCalledOnce();
      expect(result.current.messages.at(-1)?.content).toBe('Next answer');
    }
  );

  it('keeps simultaneous parent replies isolated when switching sessions', async () => {
    const api = setupOriaCore();
    const { result, rerender } = renderHook((props) => useSideChat(props), {
      initialProps: options,
    });
    const a = await startSend(result);
    rerender({ ...options, parentSessionId: 'parent-b' });
    const b = await startSend(result, 'B question');
    api.emit('message.delta', { text: 'A answer' });
    expect(result.current.streamingText).toBe('');
    api.emit('message.complete', { text: 'A answer' });
    await act(async () => {
      await a.send;
    });
    expect(result.current.isResponding).toBe(true);
    api.emit('message.complete', { text: 'B answer' }, 'real-side-2');
    await act(async () => {
      await b.send;
    });
    expect(result.current.messages.map((m) => m.content)).toEqual(['B question', 'B answer']);
    rerender(options);
    expect(result.current.messages.map((m) => m.content)).toEqual(['Why?', 'A answer']);
  });

  it('handles terminal errors and cleans up listeners before retry', async () => {
    const api = setupOriaCore();
    const { result } = renderHook(() => useSideChat(options));
    const first = await startSend(result);
    api.emit('turn.failed', { error: { message: 'Provider unavailable' } });
    await act(async () => {
      await first.send;
    });
    expect(result.current.error).toBe('Provider unavailable');
    expect(result.current.isResponding).toBe(false);
    expect(api.listeners.size).toBe(0);
    const second = await startSend(result);
    api.emit('message.complete', { text: 'Recovered' }, 'real-side-2');
    await act(async () => {
      await second.send;
    });
    expect(result.current.messages.at(-1)?.content).toBe('Recovered');
  });

  it('discards a cleared request and starts a fresh side session', async () => {
    const api = setupOriaCore();
    const { result } = renderHook(() => useSideChat(options));
    const first = await startSend(result);
    act(() => result.current.clear());
    await act(async () => {
      await first.send;
    });
    expect(result.current.messages).toEqual([]);
    expect(api.listeners.size).toBe(0);
    expect(api.oriaCore.closeSession).toHaveBeenCalledWith('real-side-1');
    const second = await startSend(result);
    api.emit('message.complete', { text: 'stale' });
    expect(result.current.messages).toHaveLength(1);
    api.emit('message.complete', { text: 'Fresh' }, 'real-side-2');
    await act(async () => {
      await second.send;
    });
    expect(result.current.messages.at(-1)?.content).toBe('Fresh');
  });

  it('unsubscribes an in-flight reply on unmount', async () => {
    const api = setupOriaCore();
    const { result, unmount } = renderHook(() => useSideChat(options));
    const pending = await startSend(result);
    unmount();
    await pending.send;
    expect(api.listeners.size).toBe(0);
    expect(api.oriaCore.closeSession).toHaveBeenCalledWith('real-side-1');
  });

  it('subscribes before submit so immediate replies are retained', async () => {
    const api = setupOriaCore();
    api.oriaCore.submitPrompt.mockImplementation(async ({ sessionId }) => {
      api.emit('message.delta', { text: 'Immediate' }, sessionId);
      api.emit('message.complete', {}, sessionId);
      return { accepted: true };
    });
    const { result } = renderHook(() => useSideChat(options));
    const pending = await startSend(result);
    await act(async () => {
      await pending.send;
    });
    expect(result.current.messages.at(-1)?.content).toBe('Immediate');
    expect(api.listeners.size).toBe(0);
  });

  it('cleans up on submit rejection and displays the actual error', async () => {
    const api = setupOriaCore();
    api.oriaCore.submitPrompt.mockRejectedValueOnce(new Error('Submission denied'));
    const { result } = renderHook(() => useSideChat(options));
    const pending = await startSend(result);
    await act(async () => {
      await pending.send;
    });
    expect(result.current.error).toBe('Submission denied');
    expect(result.current.isResponding).toBe(false);
    expect(api.listeners.size).toBe(0);
  });

  it('settles a runtime exit and recreates its session on retry', async () => {
    const api = setupOriaCore();
    const { result } = renderHook(() => useSideChat(options));
    const first = await startSend(result);
    api.emit('host.runtime-exit', {}, '');
    await act(async () => {
      await first.send;
    });
    expect(result.current.error).toContain('disconnected');
    const second = await startSend(result);
    expect(api.oriaCore.createSession).toHaveBeenCalledTimes(2);
    api.emit('message.complete', { text: 'Restarted' }, 'real-side-2');
    await act(async () => {
      await second.send;
    });
    expect(result.current.messages.at(-1)?.content).toBe('Restarted');
  });

  it('ignores a runtime exit scoped to an unrelated session', async () => {
    const api = setupOriaCore();
    const { result } = renderHook(() => useSideChat(options));
    const pending = await startSend(result);
    api.emit('host.runtime-exit', {}, 'parent-a');
    await act(async () => {});
    expect(result.current.isResponding).toBe(true);
    expect(result.current.error).toBe('');
    api.emit('message.complete', { text: 'Side reply survived' });
    await act(async () => {
      await pending.send;
    });
    expect(result.current.messages.at(-1)?.content).toBe('Side reply survived');
  });

  it('does not submit after clearing during session creation', async () => {
    const api = setupOriaCore();
    let created!: (value: { sessionId: string }) => void;
    api.oriaCore.createSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          created = resolve;
        })
    );
    const { result } = renderHook(() => useSideChat(options));
    const pending = await startSend(result);
    act(() => result.current.clear());
    await act(async () => {
      created({ sessionId: 'stale-created' });
      await pending.send;
    });
    expect(api.oriaCore.submitPrompt).not.toHaveBeenCalled();
    expect(result.current.messages).toEqual([]);
    expect(api.oriaCore.closeSession).toHaveBeenCalledWith('stale-created');
  });

  it('closes a completed cached session on unmount', async () => {
    const api = setupOriaCore();
    const { result, unmount } = renderHook(() => useSideChat(options));
    const pending = await startSend(result);
    api.emit('message.complete', { text: 'Done' });
    await act(async () => {
      await pending.send;
    });
    expect(api.oriaCore.closeSession).not.toHaveBeenCalled();
    unmount();
    expect(api.oriaCore.closeSession).toHaveBeenCalledWith('real-side-1');
  });

  it('closes a session created after unmount without submitting a prompt', async () => {
    const api = setupOriaCore();
    let created!: (value: { sessionId: string }) => void;
    api.oriaCore.createSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          created = resolve;
        })
    );
    const { result, unmount } = renderHook(() => useSideChat(options));
    const pending = await startSend(result);
    unmount();
    created({ sessionId: 'unmounted-created' });
    await pending.send;
    expect(api.oriaCore.submitPrompt).not.toHaveBeenCalled();
    expect(api.oriaCore.closeSession).toHaveBeenCalledWith('unmounted-created');
  });

  it('inherits the parent profile and project authority when creating a session', async () => {
    const api = setupOriaCore();
    const selectedProject = {
      id: 'ui-project',
      oriaCoreProjectId: 'authority-project',
      name: 'Repository',
      rootPath: '/repo',
      description: '',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const { result } = renderHook(() =>
      useSideChat({ ...options, profile: 'work', selectedProject })
    );
    const pending = await startSend(result);
    expect(api.oriaCore.createSession).toHaveBeenCalledWith({
      title: 'Side chat: Main task',
      workbenchStyle: true,
      profile: 'work',
      workspaceKind: 'project',
      projectId: 'authority-project',
      cwd: '/repo',
    });
    api.emit('message.complete', { text: 'Scoped answer' });
    await act(async () => {
      await pending.send;
    });
  });

  it('preserves the legacy agent mock path without Hermes', async () => {
    const sendMessage = vi.fn(async () => ({
      id: 'legacy-reply',
      content: 'Legacy answer',
      createdAt: new Date().toISOString(),
      source: 'newcc-native',
    }));
    vi.stubGlobal('electronAPI', { agent: { sendMessage } });
    const { result } = renderHook(() => useSideChat(options));
    const pending = await startSend(result);
    await act(async () => {
      await pending.send;
    });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'side:parent-a', mode: 'side-chat' })
    );
    expect(result.current.messages.at(-1)?.content).toBe('Legacy answer');
  });
});

describe('side chat interactive requests', () => {
  it.each([
    [
      'clarify',
      { request_id: 'prompt-1', question: 'Which environment?' },
      'Staging',
      { kind: 'clarify', requestId: 'prompt-1', answer: 'Staging' },
    ],
    [
      'sudo',
      { request_id: 'prompt-1', command: 'sudo restart', prompt: 'Enter password' },
      'private-password',
      { kind: 'sudo', requestId: 'prompt-1', password: 'private-password' },
    ],
    [
      'secret',
      { request_id: 'prompt-1', prompt: 'Enter API key' },
      'private-key',
      { kind: 'secret', requestId: 'prompt-1', value: 'private-key' },
    ],
    [
      'approval',
      { approval_id: 'approval-1', command: 'pwd', summary: 'Allow command?' },
      'once',
      { approvalId: 'approval-1', choice: 'once' },
    ],
  ])(
    'settles %s requests and responds on their exact Hermes session',
    async (kind, payload, answer, expected) => {
      const api = setupOriaCore();
      const { result } = renderHook(() => useSideChat(options));
      const first = await startSend(result);
      api.emit(`${kind}.request`, payload);
      await act(async () => {});
      expect(result.current.isResponding).toBe(false);
      await act(async () => {
        await first.send;
      });
      expect(result.current.pendingRequest).toMatchObject({ kind, sessionId: 'real-side-1' });
      expect(result.current.messages.at(-1)?.content).toContain(
        'question' in payload
          ? payload.question
          : 'prompt' in payload
            ? payload.prompt
            : payload.summary
      );
      const reply = await startSend(result, answer);
      const respond = kind === 'approval' ? api.oriaCore.respondApproval : api.oriaCore.respond;
      expect(respond).toHaveBeenCalledWith({ sessionId: 'real-side-1', ...expected });
      expect(api.oriaCore.submitPrompt).toHaveBeenCalledTimes(1);
      if (kind === 'sudo' || kind === 'secret')
        expect(JSON.stringify(result.current.messages)).not.toContain(answer);
      api.emit('message.complete', { text: 'Continued' });
      await act(async () => {
        await reply.send;
      });
      expect(result.current.pendingRequest).toBeNull();
      expect(result.current.messages.at(-1)?.content).toBe('Continued');
    }
  );

  it('keeps a pending prompt on its parent when switching side conversations', async () => {
    const api = setupOriaCore();
    const { result, rerender } = renderHook((props) => useSideChat(props), {
      initialProps: options,
    });
    const a = await startSend(result);
    api.emit('clarify.request', { request_id: 'a-question', question: 'Which A?' });
    await act(async () => {
      await a.send;
    });
    rerender({ ...options, parentSessionId: 'parent-b' });
    expect(result.current.pendingRequest).toBeNull();
    const b = await startSend(result);
    api.emit('message.complete', { text: 'B answer' }, 'real-side-2');
    await act(async () => {
      await b.send;
    });
    rerender(options);
    expect(result.current.pendingRequest?.requestId).toBe('a-question');
    const answer = await startSend(result, 'A choice');
    expect(api.oriaCore.respond).toHaveBeenCalledWith({
      kind: 'clarify',
      sessionId: 'real-side-1',
      requestId: 'a-question',
      answer: 'A choice',
    });
    api.emit('message.complete', { text: 'A answer' });
    await act(async () => {
      await answer.send;
    });
  });

  it('keeps an approval pending after an invalid response without closing its session', async () => {
    const api = setupOriaCore();
    const { result } = renderHook(() => useSideChat(options));
    const first = await startSend(result);
    api.emit('approval.request', { approval_id: 'a', command: 'pwd', choices: ['once', 'deny'] });
    await act(async () => {
      await first.send;
    });
    const invalid = await startSend(result, 'always');
    await act(async () => {
      await invalid.send;
    });
    expect(result.current.pendingRequest?.requestId).toBe('a');
    expect(api.oriaCore.respondApproval).not.toHaveBeenCalled();
    expect(api.oriaCore.closeSession).not.toHaveBeenCalled();
    const valid = await startSend(result, 'once');
    api.emit('message.complete', { text: 'Allowed' });
    await act(async () => {
      await valid.send;
    });
    expect(api.oriaCore.respondApproval).toHaveBeenCalledWith({
      sessionId: 'real-side-1',
      approvalId: 'a',
      choice: 'once',
    });
  });

  it('preserves whitespace in private replies and can retry a rejected response', async () => {
    const api = setupOriaCore();
    const { result } = renderHook(() => useSideChat(options));
    const first = await startSend(result);
    api.emit('sudo.request', { request_id: 'sudo', prompt: 'Password?' });
    await act(async () => {
      await first.send;
    });
    api.oriaCore.respond.mockRejectedValueOnce(new Error('Temporarily unavailable'));
    const failed = await startSend(result, '  private password  ');
    await act(async () => {
      await failed.send;
    });
    expect(result.current.isResponding).toBe(false);
    expect(result.current.pendingRequest?.requestId).toBe('sudo');
    expect(api.oriaCore.closeSession).not.toHaveBeenCalled();
    expect(api.oriaCore.respond).toHaveBeenCalledWith({
      kind: 'sudo',
      sessionId: 'real-side-1',
      requestId: 'sudo',
      password: '  private password  ',
    });
    const retry = await startSend(result, '  private password  ');
    api.emit('message.complete', { text: 'Done' });
    await act(async () => {
      await retry.send;
    });
    expect(result.current.pendingRequest).toBeNull();
  });

  it('captures a follow-up request emitted synchronously by respond', async () => {
    const api = setupOriaCore();
    const { result } = renderHook(() => useSideChat(options));
    const a = await startSend(result);
    api.emit('clarify.request', { request_id: 'first', question: 'First question?' });
    await act(async () => {
      await a.send;
    });
    api.oriaCore.respond.mockImplementationOnce(async () => {
      api.emit('clarify.request', { request_id: 'next', question: 'Next question?' });
    });
    const answer = await startSend(result, 'First answer');
    await act(async () => {
      await answer.send;
    });
    expect(result.current.isResponding).toBe(false);
    expect(result.current.pendingRequest?.requestId).toBe('next');
    expect(api.listeners.size).toBe(0);
  });

  it('settles a runtime exit scoped to this side session', async () => {
    const api = setupOriaCore();
    const { result } = renderHook(() => useSideChat(options));
    const first = await startSend(result);
    api.emit('host.runtime-exit');
    await act(async () => {
      await first.send;
    });
    expect(result.current.isResponding).toBe(false);
    expect(result.current.error).toContain('disconnected');
  });
});

describe('side chat request controls', () => {
  const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
  beforeEach(() =>
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() })
  );
  afterEach(() => {
    if (scrollDescriptor)
      Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollDescriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  });
  function Harness({ language = 'en' }: { language?: 'zh' | 'en' }) {
    const state = useSideChat({ ...options, language });
    return (
      <SideChatPanel
        language={language}
        parentTitle="Main"
        embedded
        {...state}
        onInputChange={state.setInput}
        onSend={state.send}
        onClear={state.clear}
        onClose={() => {}}
      />
    );
  }
  it('offers only the permitted approval choices and submits the selected response', async () => {
    const api = setupOriaCore();
    const view = render(<Harness />);
    fireEvent.change(view.container.querySelector('[data-side-chat-input]')!, {
      target: { value: 'Why?' },
    });
    fireEvent.click(view.container.querySelector('[data-side-chat-send]')!);
    await act(async () => {});
    api.emit('approval.request', {
      approval_id: 'approve',
      summary: 'Allow pwd?',
      choices: ['once', 'deny'],
    });
    await act(async () => {});
    const select = screen.getByRole('combobox', { name: 'Choose an approval response' });
    expect(screen.queryByRole('option', { name: 'Always allow' })).toBeNull();
    fireEvent.change(select, { target: { value: 'once' } });
    fireEvent.click(screen.getByRole('button', { name: 'Respond to request' }));
    await act(async () => {});
    expect(api.oriaCore.respondApproval).toHaveBeenCalledWith({
      sessionId: 'real-side-1',
      approvalId: 'approve',
      choice: 'once',
    });
    api.emit('message.complete', { text: 'Allowed' });
    await act(async () => {});
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('explains the permanent grant and confirms an Always allow answer before submitting it', async () => {
    const api = setupOriaCore();
    const view = render(<Harness />);
    fireEvent.change(view.container.querySelector('[data-side-chat-input]')!, {
      target: { value: 'Why?' },
    });
    fireEvent.click(view.container.querySelector('[data-side-chat-send]')!);
    await act(async () => {});
    api.emit('approval.request', {
      approval_id: 'approve',
      summary: 'Allow pwd?',
      choices: ['once', 'always', 'deny'],
    });
    await act(async () => {});
    fireEvent.change(screen.getByRole('combobox', { name: 'Choose an approval response' }), {
      target: { value: 'always' },
    });
    expect(
      screen.getByText('Save an allow rule for this operation, including future sessions.')
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Respond to request' }));
    await act(async () => {});
    expect(api.oriaCore.respondApproval).not.toHaveBeenCalled();
    const confirmation = screen.getByRole('group', { name: 'Confirm always allow' });
    const confirm = within(confirmation).getByRole('button', { name: 'Confirm always allow' });
    expect(confirm).toHaveFocus();
    fireEvent.click(confirm);
    await act(async () => {});
    expect(api.oriaCore.respondApproval).toHaveBeenCalledWith({
      sessionId: 'real-side-1',
      approvalId: 'approve',
      choice: 'always',
    });
  });

  it('blocks every submit gesture while the Always allow confirmation is open', async () => {
    const api = setupOriaCore();
    const view = render(<Harness />);
    const select = () => screen.getByRole('combobox', { name: 'Choose an approval response' });
    const send = () => view.container.querySelector<HTMLButtonElement>('[data-side-chat-send]')!;
    fireEvent.change(view.container.querySelector('[data-side-chat-input]')!, {
      target: { value: 'Why?' },
    });
    fireEvent.click(send());
    await act(async () => {});
    api.emit('approval.request', {
      approval_id: 'approve',
      summary: 'Allow pwd?',
      choices: ['once', 'always', 'deny'],
    });
    await act(async () => {});
    fireEvent.change(select(), { target: { value: 'always' } });
    fireEvent.click(send());
    await act(async () => {});
    const confirmation = screen.getByRole('group', { name: 'Confirm always allow' });
    // No gesture (click, Enter, Ctrl+Enter, or a programmatic submit) reaches onSend()
    // while the confirmation is open, and the send affordance is gone as well.
    fireEvent.click(send());
    fireEvent.submit(view.container.querySelector('form')!);
    fireEvent.keyDown(select(), { key: 'Enter' });
    fireEvent.keyDown(select(), { key: 'Enter', ctrlKey: true });
    await act(async () => {});
    expect(api.oriaCore.respondApproval).not.toHaveBeenCalled();
    expect(send()).toBeDisabled();
    // The confirm button is the only path through.
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Confirm always allow' }));
    await act(async () => {});
    expect(api.oriaCore.respondApproval).toHaveBeenCalledOnce();
    expect(api.oriaCore.respondApproval).toHaveBeenCalledWith({
      sessionId: 'real-side-1',
      approvalId: 'approve',
      choice: 'always',
    });
  });

  it.each(['once', 'deny'] as const)('submits %s without a confirmation step', async (choice) => {
    const api = setupOriaCore();
    const view = render(<Harness />);
    fireEvent.change(view.container.querySelector('[data-side-chat-input]')!, {
      target: { value: 'Why?' },
    });
    fireEvent.click(view.container.querySelector('[data-side-chat-send]')!);
    await act(async () => {});
    api.emit('approval.request', {
      approval_id: 'approve',
      summary: 'Allow pwd?',
      choices: ['once', 'always', 'deny'],
    });
    await act(async () => {});
    fireEvent.change(screen.getByRole('combobox', { name: 'Choose an approval response' }), {
      target: { value: choice },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Respond to request' }));
    await act(async () => {});
    expect(api.oriaCore.respondApproval).toHaveBeenCalledWith({
      sessionId: 'real-side-1',
      approvalId: 'approve',
      choice,
    });
    expect(screen.queryByRole('group', { name: 'Confirm always allow' })).toBeNull();
    expect(screen.queryByText(/including future sessions/)).toBeNull();
  });

  it('keeps the Always allow confirmation dismissible and returns focus to the response control', async () => {
    const api = setupOriaCore();
    const view = render(<Harness />);
    const send = () => view.container.querySelector<HTMLButtonElement>('[data-side-chat-send]')!;
    fireEvent.change(view.container.querySelector('[data-side-chat-input]')!, {
      target: { value: 'Why?' },
    });
    fireEvent.click(send());
    await act(async () => {});
    api.emit('approval.request', {
      approval_id: 'approve',
      summary: 'Allow pwd?',
      choices: ['once', 'always', 'deny'],
    });
    await act(async () => {});
    fireEvent.change(screen.getByRole('combobox', { name: 'Choose an approval response' }), {
      target: { value: 'always' },
    });
    fireEvent.click(send());
    await act(async () => {});
    const confirm = within(screen.getByRole('group', { name: 'Confirm always allow' })).getByRole(
      'button',
      { name: 'Confirm always allow' }
    );
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(confirm, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Confirm always allow' })).toBeNull();
    await waitFor(() => expect(send()).toHaveFocus());
    fireEvent.click(send());
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Confirm always allow' })).toBeNull();
    await waitFor(() => expect(send()).toHaveFocus());
    expect(api.oriaCore.respondApproval).not.toHaveBeenCalled();
  });

  it.each(['zh', 'en'] as const)(
    'offers a localized response action and masks secrets in %s',
    async (language) => {
      const api = setupOriaCore();
      const view = render(<Harness language={language} />);
      fireEvent.change(view.container.querySelector('[data-side-chat-input]')!, {
        target: { value: 'Why?' },
      });
      fireEvent.click(view.container.querySelector('[data-side-chat-send]')!);
      await act(async () => {});
      api.emit('secret.request', { request_id: 'key', prompt: 'Enter API key' });
      await act(async () => {});
      expect(screen.getByText('Enter API key')).toBeTruthy();
      const input = view.container.querySelector('[data-side-chat-input]')!;
      expect(input.getAttribute('type')).toBe('password');
      expect(
        screen.getByRole('button', { name: language === 'zh' ? '回复请求' : 'Respond to request' })
      ).toBeTruthy();
      fireEvent.change(input, { target: { value: 'private-key' } });
      fireEvent.click(view.container.querySelector('[data-side-chat-send]')!);
      await act(async () => {});
      expect(api.oriaCore.respond).toHaveBeenCalledWith({
        kind: 'secret',
        sessionId: 'real-side-1',
        requestId: 'key',
        value: 'private-key',
      });
      api.emit('message.complete', { text: 'Saved' });
      await act(async () => {});
      expect(view.container.textContent).not.toContain('private-key');
    }
  );
});
