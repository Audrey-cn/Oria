import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCliBotRuntime } from '../../src/modules/bot-shell/model/cliBotRuntime';
import { useBotShell } from '../../src/modules/bot-shell/hooks/useBotShell';
import { botShellVisiblePrompt } from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import type {
  BotCreateInput,
  BotOriaCoreApi,
  BotSession,
} from '../../src/modules/bot-shell/model/types';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import {
  readBotBackendConfig,
  resetBotBackendStorage,
  writeBotBackendConfig,
  type BotBackendConfig,
} from '../../src/shared/lib/botBackendStorage';

type CliEvent = {
  runId: string;
  sessionKey: string;
  engine: 'codex-cli' | 'claude-code';
  type: 'delta' | 'stderr' | 'done' | 'error';
  text?: string;
  exitCode?: number | null;
  error?: string;
};
type CliReceipt = { ok: true; runId: string } | { ok: false; error: string };
const profile = (name: string) => ({
  profile: name,
  name,
  isDefault: false,
  path: '',
  gatewayRunning: false,
  model: null,
  provider: null,
  skillCount: 0,
  description: '',
  descriptionAuto: false,
});
const session = (id: string, name: string): BotSession => ({
  sessionId: id,
  storedSessionId: id,
  profile: name,
  title: id,
  updatedAt: '2026-11-28T00:00:00Z',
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
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let oriaCore: BotOriaCoreApi;
let oriaCoreListener: Parameters<BotOriaCoreApi['onEvent']>[0] | undefined;
let listeners: Set<(event: CliEvent) => void>;
let cli: ReturnType<typeof makeCli>;
function makeCli() {
  return {
    detect: vi.fn(async () => []),
    run: vi.fn(
      async (_input: {
        engine: string;
        prompt: string;
        sessionKey: string;
        cwd?: string;
        permissionMode?: string;
      }): Promise<CliReceipt> => ({ ok: true, runId: 'run-1' })
    ),
    cancel: vi.fn(async (_runId: string) => ({ ok: true })),
    onEvent: vi.fn((listener: (event: CliEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
  };
}
function emit(event: Omit<CliEvent, 'sessionKey' | 'engine'>) {
  const input = cli.run.mock.calls.at(-1)?.[0];
  act(() => {
    listeners.forEach((listener) =>
      listener({
        sessionKey: input?.sessionKey ?? 'unused',
        engine: input?.engine as CliEvent['engine'],
        ...event,
      })
    );
  });
}
async function mount(language: 'en' | 'zh' = 'en') {
  const hook = renderHook(() => useBotShell(language));
  await waitFor(() => {
    expect(hook.result.current.selectedProfile).toBe('alpha');
    expect(hook.result.current.thread.loaded).toBe(true);
  });
  return hook;
}

function expectCoreSubmission(text: string) {
  expect(oriaCore.submitPrompt).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'a',
    text: expect.stringContaining('\n\n<oria-bot-delegation-context>\n'),
    submissionId: expect.any(String),
  });
  expect(botShellVisiblePrompt(vi.mocked(oriaCore.submitPrompt).mock.calls[0][0].text)).toBe(text);
}

beforeEach(() => {
  sessionStorage.clear();
  resetBotBackendStorage();
  localStorage.removeItem('new-cc-cli-bot-transcripts:v1');
  resetCliBotRuntime();
  oriaCoreListener = undefined;
  listeners = new Set();
  cli = makeCli();
  oriaCore = {
    listProfiles: vi.fn(async () => ['alpha', 'beta']),
    listSessions: vi.fn(async () => [session('a', 'alpha'), session('b', 'beta')]),
    activateSession: vi.fn(async () => {}),
    getHistory: vi.fn(async () => [
      { role: 'assistant' as const, content: 'Hermes history', rowId: 1 },
    ]),
    createSession: vi.fn(async () => ({
      sessionId: 'created',
      storedSessionId: 'created',
      profile: 'alpha',
      workspaceKind: 'projectless' as const,
      projectId: null,
      cwd: null,
    })),
    submitPrompt: vi.fn(async () => ({ accepted: true }) as const),
    interrupt: vi.fn(async () => ({ accepted: true, status: 'interrupted' }) as const),
    createProfile: vi.fn(async () => profile('gamma')),
    onEvent: vi.fn((listener) => {
      oriaCoreListener = listener;
      return () => {};
    }),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore, cliAgentBot: cli },
  });
});
afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  resetCliBotRuntime();
  localStorage.removeItem('new-cc-cli-bot-transcripts:v1');
  resetBotBackendStorage();
  vi.restoreAllMocks();
});

describe('Bot CLI backend routing', () => {
  it('keeps the selected Bot’s engineering flag when the user retries after session loss', async () => {
    writeBotBackendConfig('alpha', { engine: 'oriaCore', engineeringStrictMode: true });
    vi.mocked(oriaCore.submitPrompt).mockRejectedValueOnce(new Error('session_not_found'));
    const { result } = await mount();
    await act(async () => {
      expect(await result.current.sendPrompt('Review my changes')).toBe(false);
    });
    expect(result.current.thread.error).toBeTruthy();
    expect(oriaCore.submitPrompt).toHaveBeenCalledOnce();
    expect(result.current.activeSessionEpoch).toBeNull();
    await act(async () => {
      expect(await result.current.sendPrompt('Review my changes')).toBe(true);
    });
    expect(oriaCore.activateSession).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(oriaCore.submitPrompt).mock.calls;
    expect(calls).toHaveLength(2);
    const [[first], [retry]] = calls;
    expect(first).toEqual({
      sessionId: 'a',
      text: expect.any(String),
      submissionId: expect.any(String),
      engineeringStrictMode: true,
    });
    expect(botShellVisiblePrompt(first.text)).toBe('Review my changes');
    expect(retry).toEqual(first);
    expect(cli.run).not.toHaveBeenCalled();
  });

  it('keeps default Hermes submission and interruption on the existing session', async () => {
    const { result } = await mount();
    await act(async () => {
      expect(await result.current.sendPrompt('Hello Hermes')).toBe(true);
    });
    expectCoreSubmission('Hello Hermes');
    expect(cli.run).not.toHaveBeenCalled();
    expect(result.current.thread.messages.at(-1)).toMatchObject({
      role: 'user',
      text: 'Hello Hermes',
      pending: false,
    });
    expect(result.current.running).toBe(true);
    await act(async () => {
      await result.current.stopTurn();
    });
    expect(oriaCore.interrupt).toHaveBeenCalledWith('a');
    expect(result.current.running).toBe(true); // Hermes terminal events remain authoritative.
    expect(cli.cancel).not.toHaveBeenCalled();
  });

  it.each(['codex-cli', 'claude-code'] as const)(
    'routes %s prompts, streams one live reply, and settles on done',
    async (engine) => {
      writeBotBackendConfig('alpha', {
        engine,
        cwd: '/workspace/bot',
        permissionMode: 'read-only',
      });
      const receipt = deferred<CliReceipt>();
      cli.run.mockReturnValueOnce(receipt.promise);
      const { result } = await mount();
      let sending!: Promise<boolean>;
      act(() => {
        sending = result.current.sendPrompt('Inspect the workspace');
      });
      // Permission recovery precedes dispatch. Keep the IPC receipt pending for early events.
      await waitFor(() => expect(cli.run).toHaveBeenCalledOnce());
      expect(result.current.thread.messages.at(-1)).toMatchObject({
        role: 'user',
        text: 'Inspect the workspace',
      });
      expect(result.current.thread.running).toBe(true);
      expect(result.current.running).toBe(true);
      expect(result.current.selectedBot?.running).toBe(true);
      expect(result.current.motionState).toBe('thinking');
      expect(cli.run).toHaveBeenCalledExactlyOnceWith({
        engine,
        prompt: 'Inspect the workspace',
        sessionKey: expect.any(String),
        cwd: '/workspace/bot',
        permissionMode: 'read-only',
      });
      expect(oriaCore.submitPrompt).not.toHaveBeenCalled();
      // IPC events can beat the invoke receipt. Subscribe before starting the process.
      emit({ runId: 'other-run', type: 'delta', text: 'Wrong Bot' });
      emit({ runId: 'run-1', type: 'delta', text: 'First ' });
      await act(async () => {
        receipt.resolve({ ok: true, runId: 'run-1' });
        expect(await sending).toBe(true);
      });
      expect(result.current.thread.messages.at(-1)).toMatchObject({
        role: 'assistant',
        text: 'First ',
        pending: true,
      });
      emit({ runId: 'run-1', type: 'delta', text: 'reply' });
      expect(
        result.current.thread.messages.filter((message) => message.role === 'assistant')
      ).toEqual([expect.objectContaining({ text: 'First reply', pending: true })]);
      emit({ runId: 'other-run', type: 'done' });
      expect(result.current.running).toBe(true);
      emit({ runId: 'run-1', type: 'done' });
      expect(result.current.thread.messages.at(-1)).toMatchObject({
        text: 'First reply',
        pending: false,
      });
      expect(result.current.thread.error).toBeNull();
      expect(result.current.running).toBe(false);
      expect(result.current.selectedBot?.running).toBe(false);
      expect(result.current.motionState).toBe('idle');
      expect(listeners.size).toBe(1);
    }
  );

  it.each(['codex-cli', 'claude-code'] as const)(
    'settles %s errors without discarding partial output',
    async (engine) => {
      writeBotBackendConfig('alpha', { engine });
      const { result } = await mount();
      await act(async () => {
        await result.current.sendPrompt('Try a task');
      });
      emit({ runId: 'run-1', type: 'delta', text: 'Partial reply' });
      emit({ runId: 'run-1', type: 'error', error: 'CLI authentication failed' });
      expect(result.current.thread.error).toContain('CLI authentication failed');
      expect(result.current.thread.messages.at(-1)).toMatchObject({
        text: 'Partial reply',
        pending: false,
      });
      expect(result.current.running).toBe(false);
      expect(result.current.motionState).toBe('error');
      expect(listeners.size).toBe(1);
    }
  );

  it.each(['codex-cli', 'claude-code'] as const)(
    'keeps %s running until the cancellation terminal event',
    async (engine) => {
      writeBotBackendConfig('alpha', { engine });
      const { result } = await mount();
      await act(async () => {
        await result.current.sendPrompt('Long task');
      });
      emit({ runId: 'run-1', type: 'delta', text: 'Work so far' });
      const cancellation = deferred<{ ok: boolean }>();
      cli.cancel.mockReturnValueOnce(cancellation.promise);
      let stopping!: ReturnType<typeof result.current.stopTurn>;
      act(() => {
        stopping = result.current.stopTurn();
      });
      expect(cli.cancel).toHaveBeenCalledWith('run-1');
      expect(oriaCore.interrupt).not.toHaveBeenCalled();
      expect(result.current.running).toBe(true);
      expect(result.current.selectedBot?.running).toBe(true);
      expect(result.current.thread.messages.at(-1)).toMatchObject({
        text: 'Work so far',
        pending: true,
      });
      await act(async () => {
        cancellation.resolve({ ok: true });
        await stopping;
      });
      expect(result.current.running).toBe(true);
      await act(async () => {
        expect(await result.current.sendPrompt('Still locked')).toBe(false);
      });
      emit({ runId: 'run-1', type: 'delta', text: ' before exit' });
      emit({ runId: 'run-1', type: 'done' });
      expect(result.current.running).toBe(false);
      expect(result.current.thread.messages.at(-1)).toMatchObject({
        text: 'Work so far before exit',
        pending: false,
      });
      expect(listeners.size).toBe(1);
    }
  );

  it('does not launch a CLI process after stop was accepted before dispatch', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    const { result } = await mount();
    await act(async () => {
      const sending = result.current.sendPrompt('Stop immediately');
      expect(await result.current.stopTurn()).toBe(true);
      expect(await sending).toBe(false);
    });
    expect(cli.run).not.toHaveBeenCalled();
    expect(cli.cancel).not.toHaveBeenCalled();
    expect(oriaCore.interrupt).not.toHaveBeenCalled();
    expect(result.current.running).toBe(false);
    expect(result.current.thread.messages).toEqual([]);
    await act(async () => {
      expect(await result.current.sendPrompt('Retry')).toBe(true);
    });
    expect(cli.run).toHaveBeenCalledOnce();
    emit({ runId: 'run-1', type: 'done' });
  });

  it('cancels a pending start when its run ID arrives after stop', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    const receipt = deferred<CliReceipt>();
    cli.run.mockReturnValueOnce(receipt.promise);
    const { result } = await mount();
    let sending!: Promise<boolean>;
    act(() => {
      sending = result.current.sendPrompt('Start slowly');
    });
    await waitFor(() => expect(cli.run).toHaveBeenCalledOnce());
    let stopping!: ReturnType<typeof result.current.stopTurn>;
    act(() => {
      stopping = result.current.stopTurn();
    });
    expect(result.current.running).toBe(true);
    expect(cli.cancel).not.toHaveBeenCalled();
    await act(async () => {
      receipt.resolve({ ok: true, runId: 'run-1' });
      expect(await sending).toBe(false);
      expect(await stopping).toBe(true);
    });
    expect(cli.cancel).toHaveBeenCalledExactlyOnceWith('run-1');
    expect(result.current.running).toBe(true);
    emit({ runId: 'run-1', type: 'done' });
    expect(result.current.running).toBe(false);
  });

  it.each(['en', 'zh'] as const)(
    'shows a bilingual missing-bridge error in %s',
    async (language) => {
      writeBotBackendConfig('alpha', { engine: 'codex-cli' });
      Object.defineProperty(window, 'electronAPI', { configurable: true, value: { oriaCore } });
      const { result } = await mount(language);
      await act(async () => {
        expect(await result.current.sendPrompt('Run task')).toBe(false);
      });
      const error = result.current.thread.error ?? result.current.error;
      expect(error).toMatch(/CLI.*unavailable/i);
      expect(error).toMatch(/[\u4e00-\u9fff]/);
      expect(result.current.running).toBe(false);
      expect(oriaCore.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it('runs CLI bots even when the Hermes event stream is unavailable', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    vi.mocked(oriaCore.onEvent).mockImplementation(() => {
      throw new Error('Hermes offline');
    });
    const { result } = await mount();
    await act(async () => {
      expect(await result.current.sendPrompt('Use CLI')).toBe(true);
    });
    expect(cli.run).toHaveBeenCalledOnce();
    expect(result.current.motionState).toBe('thinking');
    expect(result.current.error).toBeNull();
    emit({ runId: 'run-1', type: 'done' });
    expect(result.current.running).toBe(false);
  });

  it('surfaces a rejected run and permits retry', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    cli.run.mockRejectedValueOnce(new Error('Executable missing'));
    const { result } = await mount();
    await act(async () => {
      expect(await result.current.sendPrompt('First try')).toBe(false);
    });
    expect(result.current.thread.error).toBe('Executable missing');
    expect(result.current.running).toBe(false);
    expect(listeners.size).toBe(1);
    await act(async () => {
      expect(await result.current.sendPrompt('Retry')).toBe(true);
    });
    expect(result.current.thread.error).toBeNull();
    emit({ runId: 'run-1', type: 'done' });
  });

  it('surfaces a failed P3-A run receipt without waiting for an event', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    cli.run.mockResolvedValueOnce({ ok: false, error: 'codex is not available locally.' });
    const { result } = await mount();
    await act(async () => {
      expect(await result.current.sendPrompt('Start task')).toBe(false);
    });
    expect(result.current.thread.error).toBe('codex is not available locally.');
    expect(result.current.running).toBe(false);
    expect(listeners.size).toBe(1);
  });

  it('keeps streaming while unmounted and restores the transcript on remount', async () => {
    writeBotBackendConfig('alpha', { engine: 'claude-code' });
    const { result, unmount } = await mount();
    await act(async () => {
      await result.current.sendPrompt('Long task');
    });
    emit({ runId: 'run-1', type: 'stderr', text: 'CLI progress diagnostic' });
    expect(result.current.thread.messages.at(-1)?.text).toBe('Long task');
    expect(result.current.running).toBe(true);
    unmount();
    expect(cli.cancel).not.toHaveBeenCalled();
    expect(listeners.size).toBe(1);
    emit({ runId: 'run-1', type: 'delta', text: 'While in Workbench' });
    const remounted = await mount();
    expect(remounted.result.current.thread.messages.at(-1)?.text).toBe('While in Workbench');
    expect(remounted.result.current.running).toBe(true);
    expect(cli.onEvent).toHaveBeenCalledOnce();
    emit({ runId: 'run-1', type: 'done' });
    expect(remounted.result.current.running).toBe(false);
  });

  it('does not let Hermes runtime shutdown settle an independent CLI run', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    const { result } = await mount();
    await act(async () => {
      await result.current.sendPrompt('Independent CLI task');
    });
    act(() => {
      oriaCoreListener?.({
        type: 'host.runtime-exit',
        session_id: '',
        payload: {},
        receivedAt: Date.now(),
        ownerId: 1,
      });
    });
    expect(result.current.running).toBe(true);
    expect(result.current.thread.error).toBeNull();
    emit({ runId: 'run-1', type: 'delta', text: 'CLI still responding' });
    emit({ runId: 'run-1', type: 'done' });
    expect(result.current.thread.messages.at(-1)?.text).toBe('CLI still responding');
    expect(result.current.running).toBe(false);
  });

  it('does not inherit running state from a Hermes session on a CLI-backed Bot', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    vi.mocked(oriaCore.listSessions).mockResolvedValue([
      { ...session('a', 'alpha'), running: true } as BotSession,
    ]);
    const { result } = await mount();
    await act(async () => {
      await result.current.sendPrompt('CLI task');
    });
    emit({ runId: 'run-1', type: 'done' });
    expect(result.current.running).toBe(false);
    expect(result.current.selectedBot?.running).toBe(false);
    expect(result.current.selectedBot?.motionState).toBe('idle');
  });

  it('coalesces CLI follow-ups into one continuation after the original process exits', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    vi.mocked(oriaCore.listSessions).mockResolvedValue([]);
    const { result } = await mount();
    await act(async () => {
      expect(await result.current.sendPrompt('CLI task')).toBe(true);
      expect(await result.current.sendPrompt('Keep the first result.')).toBe(true);
      expect(await result.current.sendPrompt('Add a summary.')).toBe(true);
    });
    expect(oriaCore.createSession).not.toHaveBeenCalled();
    expect(oriaCore.getHistory).not.toHaveBeenCalled();
    expect(cli.run).toHaveBeenCalledOnce();
    expect(result.current.thread.messages).toEqual([
      expect.objectContaining({ role: 'user', text: 'CLI task' }),
    ]);
    emit({ runId: 'run-1', type: 'delta', text: 'First result' });
    cli.run.mockResolvedValueOnce({ ok: true, runId: 'run-2' });
    emit({ runId: 'run-1', type: 'done' });
    await waitFor(() => expect(cli.run).toHaveBeenCalledTimes(2));
    expect(cli.run.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        sessionKey: cli.run.mock.calls[0][0].sessionKey,
        prompt: expect.stringMatching(
          /First result[\s\S]*Keep the first result\.[\s\S]*Add a summary\./
        ),
      })
    );
    expect(cli.cancel).not.toHaveBeenCalled();
    emit({ runId: 'run-2', type: 'done' });
  });

  it('returns to the real Hermes session after changing the Bot backend', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    const { result } = await mount();
    await act(async () => {
      await result.current.sendPrompt('CLI task');
    });
    emit({ runId: 'run-1', type: 'done' });
    writeBotBackendConfig('alpha', { engine: 'oriaCore' });
    await act(async () => {
      expect(await result.current.sendPrompt('Back to Hermes')).toBe(true);
    });
    expectCoreSubmission('Back to Hermes');
    expect(result.current.activeSessionId).toBe('a');
    expect(result.current.thread.messages[0]?.text).toBe('Hermes history');
    expect(cli.run).toHaveBeenCalledOnce();
  });

  it('keeps CLI output on its owning Bot across navigation and refresh', async () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    const { result } = await mount();
    await act(async () => {
      await result.current.sendPrompt('Alpha task');
    });
    const key = cli.run.mock.calls[0][0].sessionKey;
    await act(async () => {
      result.current.selectProfile('beta');
    });
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    emit({ runId: 'run-1', type: 'delta', text: 'Alpha reply' });
    expect(result.current.thread.messages.some((message) => message.text === 'Alpha reply')).toBe(
      false
    );
    expect(result.current.cards.find((card) => card.profile === 'alpha')?.running).toBe(true);
    emit({ runId: 'run-1', type: 'done' });
    await act(async () => {
      result.current.selectProfile('alpha');
      await result.current.refresh();
    });
    expect(result.current.thread.messages.at(-1)?.text).toBe('Alpha reply');
    await act(async () => {
      await result.current.sendPrompt('Follow-up');
    });
    expect(cli.run.mock.calls[1][0].sessionKey).toBe(key);
    emit({ runId: 'run-1', type: 'done' });
  });

  it.each(['', 'Inspect'])('rejects CLI attachments and reports failure for %s', async (text) => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    const { result } = await mount();
    await act(async () => {
      expect(
        await result.current.sendPrompt(text, [{ id: 'file', kind: 'file', name: 'notes.txt' }])
      ).toBe(false);
    });
    expect(result.current.thread.error).toMatch(/attachments/i);
    expect(result.current.thread.error).toMatch(/[\u4e00-\u9fff]/);
    expect(cli.run).not.toHaveBeenCalled();
    expect(result.current.thread.messages).toEqual([]);
  });

  it.each(['oriaCore', 'codex-cli'] as const)(
    'stops the original %s run after config changes, navigation and remount',
    async (engine) => {
      writeBotBackendConfig('alpha', { engine });
      let { result, unmount } = await mount();
      await act(async () => {
        await result.current.sendPrompt('Original run');
      });
      writeBotBackendConfig('alpha', {
        engine: engine === 'oriaCore' ? 'claude-code' : 'oriaCore',
      });
      await act(async () => {
        result.current.selectProfile('beta');
      });
      await act(async () => {
        result.current.selectProfile('alpha');
      });
      expect(result.current.running).toBe(true);
      unmount();
      ({ result, unmount } = await mount());
      expect(result.current.running).toBe(true);
      expect(result.current.selectedBot?.running).toBe(true);
      await act(async () => {
        expect(await result.current.sendPrompt('Do not dispatch before Stop')).toBe(true);
        await result.current.stopTurn();
      });
      expect(result.current.pendingSteerCount).toBe(0);
      if (engine === 'oriaCore') {
        expect(oriaCore.interrupt).toHaveBeenCalledWith('a');
        expect(cli.run).not.toHaveBeenCalled();
      } else {
        expect(cli.cancel).toHaveBeenCalledWith('run-1');
        expect(oriaCore.interrupt).not.toHaveBeenCalled();
        emit({ runId: 'run-1', type: 'done' });
      }
    }
  );

  it.each([false, true])('isolates session runtime exit while detached=%s', async (detached) => {
    const hook = await mount();
    const host = (type: string, id: string, payload: unknown) =>
      act(() =>
        oriaCoreListener?.({
          type,
          session_id: id,
          payload,
          receivedAt: Date.now(),
          ownerId: 1,
        })
      );
    host('message.delta', 'a', { text: 'Alpha draft' });
    host('message.delta', 'b', { text: 'Beta draft' });
    host('tool.start', 'b', {
      tool_id: 'delegation',
      name: 'delegate_task',
      args: { goal: 'Review' },
    });
    host('tool.complete', 'b', {
      tool_id: 'delegation',
      name: 'delegate_task',
      result: { status: 'dispatched', delegation_id: 'batch', subagent_ids: ['reviewer'] },
    });
    if (detached) hook.unmount();
    host('host.runtime-exit', 'a', {});
    const { result } = detached ? await mount() : hook;
    expect(result.current.thread.running).toBe(false);
    await act(async () => {
      result.current.selectProfile('beta');
    });
    expect(result.current.thread.running).toBe(true);
    expect(result.current.thread.draft).toBe('Beta draft');
    expect(result.current.taskRecoveries[0]?.status).toBe('dispatched');
  });

  it('waits for CLI exit before deleting a profile and clearing its transcript', async () => {
    const deleteProfile = vi.fn(async () => ({}));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { oriaCore, cliAgentBot: cli, oriaCoreRuntime: { deleteProfile } },
    });
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    const { result } = await mount();
    await act(async () => {
      await result.current.sendPrompt('Long run');
    });
    let deleting!: Promise<boolean>;
    act(() => {
      deleting = result.current.deleteBot();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(cli.cancel).toHaveBeenCalledWith('run-1');
    expect(deleteProfile).not.toHaveBeenCalled();
    emit({ runId: 'run-1', type: 'done' });
    await act(async () => {
      expect(await deleting).toBe(true);
    });
    expect(deleteProfile).toHaveBeenCalledWith({ profile: 'alpha' });
    expect(localStorage.getItem('new-cc-cli-bot-transcripts:v1')).not.toContain('Long run');
  });

  it('persists the backend against the successfully created profile', async () => {
    const { result } = await mount();
    const backend: BotBackendConfig = {
      engine: 'claude-code',
      cwd: '/project',
      permissionMode: 'read-only',
    };
    const input: BotCreateInput & { backend: BotBackendConfig } = { name: 'Gamma', backend };
    await act(async () => {
      expect(await result.current.createBot(input)).toBe(true);
    });
    expect(readBotBackendConfig('gamma')).toEqual(backend);
    expect(oriaCore.createProfile).toHaveBeenCalledWith({
      name: 'Gamma',
      cloneSource: { kind: 'none' },
    });
  });

  it('does not save a backend when profile creation fails', async () => {
    vi.mocked(oriaCore.createProfile!).mockRejectedValueOnce(new Error('Creation failed'));
    const { result } = await mount();
    const input: BotCreateInput & { backend: BotBackendConfig } = {
      name: 'Gamma',
      backend: { engine: 'codex-cli' },
    };
    await act(async () => {
      expect(await result.current.createBot(input)).toBe(false);
    });
    expect(readBotBackendConfig('gamma')).toEqual({ engine: 'oriaCore' });
  });
});
