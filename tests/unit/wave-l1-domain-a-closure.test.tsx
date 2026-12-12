import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApprovalPrompt } from '../../src/modules/oria-shell/components/ApprovalPrompt';
import {
  useOriaCoreComposerSubmit,
  type PendingConversationGoal,
} from '../../src/modules/oria-shell/hooks/useOriaCoreComposerSubmit';
import { useOriaCoreNewConversationDraft } from '../../src/modules/oria-shell/hooks/useOriaCoreNewConversationDraft';
import { useOriaCoreThreadHeader } from '../../src/modules/oria-shell/hooks/useOriaCoreThreadHeader';
import {
  OriaCoreTurnQueueAuthority,
  type OriaCoreTurnQueueAuthorityPorts,
} from '../../src/modules/oria-shell/hooks/useOriaCoreTurnQueue';
import type { OriaCoreTurnQueueSnapshotView } from '../../src/modules/oria-shell/model/types';
import type { MediaRecorderLike } from '../../src/widgets/composer/model/endpointDictation';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';

vi.mock('../../src/stores/useAppStore', () => ({
  useAppStore: (selector: (state: { settings: object }) => unknown) =>
    selector({ settings: { voiceDictationEnabled: true } }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Workbench closed-loop regressions', () => {
  it.each(['committed', 'failed', 'threw'] as const)(
    'only hands off the goal for a committed new conversation (%s)',
    async (outcome) => {
      type SubmitOptions = Parameters<typeof useOriaCoreComposerSubmit>[0];
      const pendingGoalRef = { current: null as PendingConversationGoal | null };
      const startConversation = vi.fn<SubmitOptions['chat']['startConversation']>(async () => {
        if (outcome === 'threw') throw new Error('Start IPC disconnected');
        return outcome === 'failed'
          ? { status: 'failed', error: 'Start was rejected' }
          : { status: 'committed', sessionId: 'created-session' };
      });
      const { result } = renderHook(() => {
        const controller = useOriaCoreNewConversationDraft();
        const newConversationDraftRef = useRef(controller);
        newConversationDraftRef.current = controller;
        return useOriaCoreComposerSubmit({
          chat: {
            invalidateSessionCreationIntent: vi.fn(),
            enterNewConversationDraft: vi.fn(),
            beginSessionCreationIntent: vi.fn(),
            reportError: vi.fn(),
            startConversation,
          },
          projection: { activeSessionId: null, sessions: [] },
          draft: 'Review the implementation',
          newConversationDraftRef,
          activeNewConversationDraft: controller.draft,
          goalArmed: true,
          goalArmingMode: 'set',
          pendingGoalRef,
          setDraft: vi.fn(),
          setGoalArmingMode: vi.fn(),
          setAttachmentConsumeNonce: vi.fn(),
          setNewConversationStartUncertainty: vi.fn(),
          newConversationStartUncertainty: null,
          markProfileHandoffSelectionIntent: vi.fn(),
          composerCatalogRef: { current: { catalog: null, stale: true } },
          composerCapabilityAuthorityRef: { current: { stale: true } },
          settings: { language: 'en' },
        } as unknown as SubmitOptions);
      });

      await act(async () => {
        await expect(result.current.send()).resolves.toBe(outcome === 'committed');
      });
      expect(startConversation).toHaveBeenCalledOnce();
      expect(pendingGoalRef.current).toEqual(
        outcome === 'committed'
          ? { sessionId: 'created-session', objective: 'Review the implementation' }
          : null
      );

      act(() => result.current.abandonNewConversationDraft());
      expect(pendingGoalRef.current).toBeNull();
    }
  );

  it('copies a cold sidebar session transcript after acquiring history ownership', async () => {
    const getHistory = vi
      .fn()
      .mockRejectedValueOnce(new Error('Renderer 1 does not own Oria session older-session'))
      .mockResolvedValueOnce([
        { role: 'user', content: 'Summarize the decisions.' },
        { role: 'assistant', content: 'The team approved the plan.' },
      ]);
    const activateSession = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const reportError = vi.fn();
    vi.stubGlobal('electronAPI', { oriaCore: { getHistory, activateSession } });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const options = {
      chat: { reportError },
      projection: {
        activeSessionId: 'active-session',
        sessions: [{ sessionId: 'older-session', title: 'Decisions' }],
        messages: [{ role: 'assistant', content: 'Active conversation' }],
      },
      sessions: [],
      settings: { language: 'en' },
      projects: [],
      taskStatusBySessionId: {},
    } as unknown as Parameters<typeof useOriaCoreThreadHeader>[0];
    const { result } = renderHook(() => useOriaCoreThreadHeader(options));

    await result.current.copySessionAsMarkdown('older-session');

    expect(activateSession).toHaveBeenCalledExactlyOnceWith('older-session');
    expect(getHistory.mock.calls).toEqual([['older-session'], ['older-session']]);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      '# Decisions\n\n[user] Summarize the decisions.\n\n[assistant] The team approved the plan.'
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it('reorders the queue with exactly the required adjacent swaps', async () => {
    const target = { sessionId: 'workbench', profile: null };
    const order = ['a', 'b', 'c', 'd'];
    let revision = 1;
    const snapshot = (): OriaCoreTurnQueueSnapshotView => ({
      profile: null,
      storedSessionId: target.sessionId,
      state: 'active',
      revision,
      pauseReason: null,
      items: order.map((queueItemId, position) => ({
        queueItemId,
        position,
        text: queueItemId,
        status: 'queued',
        dispatchToken: null,
        turnId: null,
        createdAt: 1,
        updatedAt: 1,
      })),
    });
    const unavailable = async () => {
      throw new Error('Unexpected queue operation');
    };
    const moveQueuedTurn = vi.fn<OriaCoreTurnQueueAuthorityPorts['moveQueuedTurn']>(
      async ({ queueItemId, expectedRevision, direction }) => {
        const index = order.indexOf(queueItemId);
        // Bound the fake IPC to let a broken loop fail immediately.
        if (revision >= 5 || index <= 0 || expectedRevision !== revision || direction !== 'up') {
          throw new Error('Unexpected adjacent swap');
        }
        order.splice(index, 1);
        order.splice(index - 1, 0, queueItemId);
        revision += 1;
        return { ok: true, value: snapshot() };
      }
    );
    const queue = new OriaCoreTurnQueueAuthority({
      listTurnQueue: async () => ({ ok: true, value: snapshot() }),
      enqueueTurn: unavailable,
      editQueuedTurn: unavailable,
      moveQueuedTurn,
      removeQueuedTurn: unavailable,
      sendQueuedTurnNow: unavailable,
      resumeTurnQueue: unavailable,
      createIdempotencyKey: () => 'queue-key',
      reportError: vi.fn(),
    });

    await queue.refresh(target);
    await expect(queue.reorder(target, ['d', 'b', 'a', 'c'])).resolves.toBe(true);
    expect(
      moveQueuedTurn.mock.calls.map(([input]) => [input.queueItemId, input.expectedRevision])
    ).toEqual([
      ['d', 1],
      ['d', 2],
      ['d', 3],
      ['b', 4],
    ]);
    expect(queue.getSnapshot(target)?.items.map(({ queueItemId }) => queueItemId)).toEqual([
      'd',
      'b',
      'a',
      'c',
    ]);
  });

  it('keeps an endpoint transcription failure visible after recording goes idle', async () => {
    const recorder: MediaRecorderLike = {
      start: vi.fn(),
      stop: () => {
        recorder.ondataavailable?.({ data: new Blob(['recorded audio']) });
        recorder.onstop?.();
      },
      ondataavailable: null,
      onstop: null,
      onerror: null,
      mimeType: 'audio/webm',
    };
    vi.stubGlobal(
      'MediaRecorder',
      class {
        constructor() {
          return recorder;
        }
      }
    );
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: vi.fn() }] }) },
    });
    const transcribe = vi.fn().mockResolvedValue({ ok: false, error: 'Transcription unavailable' });
    vi.stubGlobal('electronAPI', { voiceInput: { transcribe } });

    await act(async () => {
      render(
        <InputArea
          sessionId="voice-session"
          input=""
          isResponding={false}
          modelProvider="ollama"
          modelName="qwen2.5"
          mode="agent"
          runMode="standard"
          language="en"
          hasMessages={false}
          agentStatus="configured"
          voice={{
            endpoint: 'https://transcribe.example',
            model: 'whisper',
            apiKey: '',
            deviceId: '',
          }}
          onInputChange={vi.fn()}
          onSend={vi.fn()}
          onOpenSettings={vi.fn()}
          onStop={vi.fn()}
          onSteer={vi.fn()}
        />
      );
    });
    const voice = screen.getByRole('button', { name: 'Dictate' });
    await act(async () => void fireEvent.click(voice));
    expect(voice.getAttribute('data-voice-listening')).toBe('true');
    await act(async () => void fireEvent.click(voice));

    await waitFor(() => expect(transcribe).toHaveBeenCalledOnce());
    expect(screen.getByRole('status', { name: 'Dictation status' }).textContent).toBe(
      'Unable to transcribe audio'
    );
    expect(voice.getAttribute('data-voice-listening')).toBe('false');

    await act(async () => void fireEvent.click(voice));
    expect(voice.getAttribute('data-voice-listening')).toBe('true');
    expect(screen.getByRole('status', { name: 'Dictation status' }).textContent).toBe(
      'Stop dictation'
    );
  });

  it('blocks repeated approval submissions and shows IPC failures with retry enabled', async () => {
    let rejectResponse!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, reject) => {
      rejectResponse = reject;
    });
    const onRespond = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(undefined);
    render(
      <ApprovalPrompt
        prompt={{
          kind: 'clarify',
          requestId: 'request',
          sessionId: 'session',
          payload: { question: 'Which environment?' },
        }}
        language="en"
        onRespond={onRespond}
      />
    );
    const answer = screen.getByRole<HTMLInputElement>('textbox', { name: 'Your response' });
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Submit' });
    const skip = screen.getByRole<HTMLButtonElement>('button', { name: 'Skip' });
    fireEvent.change(answer, { target: { value: 'Staging' } });

    act(() => {
      fireEvent.submit(submit.form!);
      fireEvent.submit(submit.form!);
    });
    expect(onRespond).toHaveBeenCalledExactlyOnceWith('Staging');
    expect(submit.disabled).toBe(true);
    expect(skip.disabled).toBe(true);

    await act(async () => rejectResponse(new Error('IPC disconnected')));
    expect(screen.getByRole('alert').textContent).toBe('Could not send your response. Try again.');
    expect(submit.disabled).toBe(false);
    expect(answer.value).toBe('Staging');

    await act(async () => void fireEvent.click(submit));
    expect(onRespond).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
