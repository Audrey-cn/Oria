import type { ComponentProps } from 'react';
import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../src/stores/useAppStore';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import { InputToolbar } from '../../src/widgets/composer/ui/InputToolbar';

vi.mock('../../src/shared/ui/model-selector/ModelSelector', () => ({
  ModelSelector: () => <button type="button">Model</button>,
}));
vi.mock('../../src/features/permission-settings', () => ({
  RunModeSelector: () => <button type="button">Run mode</button>,
}));

const initialSettings = useAppStore.getState().settings;
let renderer: RenderedTree | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    dispatchEvent: window.dispatchEvent.bind(window),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    electronAPI: {},
  });
  useAppStore.setState({ settings: { ...initialSettings, voiceDictationEnabled: true } });
});

afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  useAppStore.setState({ settings: initialSettings });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

vi.mock('../../src/widgets/composer/ui/InputToolbar', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/widgets/composer/ui/InputToolbar')>();
  return { ...actual, InputToolbar: vi.fn(actual.InputToolbar) };
});

let initialInput: React.ReactElement<ComponentProps<typeof InputArea>>;
async function mount(overrides: Partial<ComponentProps<typeof InputArea>> = {}) {
  const onInputChange = vi.fn();
  const onSend = vi.fn().mockResolvedValue(true);
  await act(async () => {
    initialInput = (
      <InputArea
        sessionId="composer-settings-import"
        input="Keep this draft"
        isResponding={false}
        modelProvider="ollama"
        modelName="qwen2.5"
        mode="agent"
        runMode="standard"
        language="en"
        hasMessages={false}
        agentStatus="configured"
        capabilities={{ runningSubmit: 'queue', attachments: true, goal: true }}
        onInputChange={onInputChange}
        onSend={onSend}
        onOpenSettings={vi.fn()}
        onStop={vi.fn()}
        onSteer={vi.fn()}
        {...overrides}
      />
    );
    renderer = create(initialInput);
  });
  return { onInputChange, onSend };
}

async function setDictationEnabled(enabled: boolean) {
  await act(async () => {
    useAppStore.setState({
      settings: { ...useAppStore.getState().settings, voiceDictationEnabled: enabled },
    });
  });
}

async function clickVoice() {
  await act(async () => {
    renderer!.root.findByProps({ 'data-composer-action': 'voice' }).props.onClick();
  });
}

function file(name = 'notes.txt'): File {
  return { name, arrayBuffer: async () => new TextEncoder().encode('notes').buffer } as File;
}

function startImport(entry: 'drop' | 'paste', imported = file()) {
  if (entry === 'drop') {
    renderer!.root.findByProps({ 'data-task-canvas-composer': 'true' }).props.onDrop({
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      dataTransfer: { files: [imported], getData: () => '' },
    });
  } else {
    renderer!.root.findByType('textarea').props.onPaste({
      preventDefault: vi.fn(),
      clipboardData: { files: [imported] },
    });
  }
}

async function importFile(entry: 'drop' | 'paste', imported = file()) {
  await act(async () => startImport(entry, imported));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function switchSession(sessionId: string) {
  await act(async () => {
    renderer!.update(<InputArea {...initialInput.props} sessionId={sessionId} />);
  });
}

function renderedText(node: HostNode): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : renderedText(child)))
    .join('');
}

function pressEnter() {
  renderer!.root.findByType('textarea').props.onKeyDown({
    key: 'Enter',
    preventDefault: vi.fn(),
    nativeEvent: {},
  });
}

describe('composer attachment import ownership', () => {
  it.each(['drop', 'paste'] as const)(
    'blocks same-event Enter until the %s import completes',
    async (entry) => {
      const saved = deferred<{ success: boolean; filePath: string }>();
      Object.assign(window, {
        electronAPI: { filesystem: { saveClipboardFile: () => saved.promise } },
      });
      const { onSend } = await mount();
      await act(async () => {
        // Start the import and submit before React can render pending-import state.
        startImport(entry);
        pressEnter();
      });
      expect(onSend).not.toHaveBeenCalled();
      expect(vi.mocked(InputToolbar).mock.lastCall![0].canSend).toBe(false);
      await act(async () => saved.resolve({ success: true, filePath: '/attachments/notes.txt' }));
      expect(vi.mocked(InputToolbar).mock.lastCall![0].canSend).toBe(true);
      await act(async () => pressEnter());
      expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, ['/attachments/notes.txt']);
    }
  );

  it('waits for every concurrent import and releases the send guard after a failure', async () => {
    const first = deferred<{ success: boolean; filePath: string }>();
    const second = deferred<{ success: boolean; filePath: string }>();
    Object.assign(window, {
      electronAPI: {
        filesystem: {
          saveClipboardFile: vi
            .fn()
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise),
        },
      },
    });
    const { onSend } = await mount();
    await importFile('paste', file('first.txt'));
    await importFile('drop', file('second.txt'));
    await act(async () => first.resolve({ success: true, filePath: '/attachments/first.txt' }));
    await act(async () => pressEnter());
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => second.reject(new Error('Import failed.')));
    expect(vi.mocked(InputToolbar).mock.lastCall![0].canSend).toBe(true);
    expect(renderedText(renderer!.root.findByProps({ role: 'alert' }))).toContain(
      'second.txt · Could not add the attachment. Check the file and try again.'
    );
    expect(renderedText(renderer!.root.findByProps({ role: 'alert' }))).not.toContain(
      'Import failed.'
    );
    await act(async () => pressEnter());
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, ['/attachments/first.txt']);
  });

  it('clears completed attachments and errors when the session changes', async () => {
    Object.assign(window, {
      electronAPI: {
        filesystem: {
          saveClipboardFile: vi
            .fn()
            .mockResolvedValueOnce({ success: true, filePath: '/attachments/session-a.txt' })
            .mockRejectedValueOnce(new Error('Session A failure.')),
        },
      },
    });
    const { onSend } = await mount();
    await importFile('paste', file('session-a.txt'));
    await importFile('drop');
    await switchSession('session-b');
    expect(renderer!.root.findAllByProps({ 'data-composer-attachments': true })).toHaveLength(0);
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    await act(async () => pressEnter());
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, []);
  });

  it.each([true, false])('discards stale completion across A-B-A (success=%s)', async (success) => {
    const oldImport = deferred<{ success: boolean; filePath?: string; error?: string }>();
    Object.assign(window, {
      electronAPI: { filesystem: { saveClipboardFile: () => oldImport.promise } },
    });
    const { onSend } = await mount({ sessionId: 'session-a' });
    await importFile('paste', file('old.txt'));
    await switchSession('session-b');
    // Session B is free to submit while A's native save is still pending.
    await act(async () => pressEnter());
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, []);
    onSend.mockClear();
    await switchSession('session-a');
    await act(async () =>
      oldImport.resolve({ success, filePath: '/attachments/old.txt', error: 'Old failure.' })
    );
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    await act(async () => pressEnter());
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, []);
  });

  it('does not let an old import completion release the new session import guard', async () => {
    const oldImport = deferred<{ success: boolean; filePath: string }>();
    const newImport = deferred<{ success: boolean; filePath: string }>();
    Object.assign(window, {
      electronAPI: {
        filesystem: {
          saveClipboardFile: vi
            .fn()
            .mockReturnValueOnce(oldImport.promise)
            .mockReturnValueOnce(newImport.promise),
        },
      },
    });
    const { onSend } = await mount({ sessionId: 'session-a' });
    await importFile('drop');
    await switchSession('session-b');
    await importFile('paste', file('new.txt'));
    await act(async () => oldImport.resolve({ success: true, filePath: '/attachments/old.txt' }));
    await act(async () => pressEnter());
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => newImport.resolve({ success: true, filePath: '/attachments/new.txt' }));
    await act(async () => pressEnter());
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, ['/attachments/new.txt']);
  });

  it('stops a stale file read before saving its contents', async () => {
    const contents = deferred<ArrayBuffer>();
    const saveClipboardFile = vi.fn();
    Object.assign(window, { electronAPI: { filesystem: { saveClipboardFile } } });
    await mount();
    await importFile('paste', { name: 'old.txt', arrayBuffer: () => contents.promise } as File);
    await switchSession('session-b');
    await act(async () => contents.resolve(new ArrayBuffer(0)));
    expect(saveClipboardFile).not.toHaveBeenCalled();
  });

  it('isolates pending file-picker selections from a new session', async () => {
    const selection = deferred<Array<{ id: string; filename: string }>>();
    Object.assign(window, {
      electronAPI: { filesystem: { selectFiles: () => selection.promise } },
    });
    const { onSend } = await mount();
    await act(async () => {
      vi.mocked(InputToolbar).mock.lastCall![0].onSelectFiles();
      pressEnter();
    });
    expect(onSend).not.toHaveBeenCalled();
    await switchSession('session-b');
    await act(async () => selection.resolve([{ id: '/attachments/old.txt', filename: 'old.txt' }]));
    await act(async () => pressEnter());
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, []);
  });

  it.each(['send', 'queue', 'steer'] as const)(
    'keeps a new session draft when the old session %s completes',
    async (action) => {
      const accepted = deferred<boolean>();
      const onSend = vi.fn(() => accepted.promise);
      const onQueue = vi.fn(() => accepted.promise);
      const onSteer = vi.fn(() => accepted.promise);
      Object.assign(window, {
        electronAPI: {
          filesystem: {
            saveClipboardFile: async () => ({ success: true, filePath: '/attachments/new.txt' }),
          },
        },
      });
      const { onInputChange } = await mount({
        onSend,
        onQueue,
        onSteer,
        isResponding: action !== 'send',
        capabilities: {
          runningSubmit: action === 'steer' ? 'steer' : 'queue',
          attachments: true,
          goal: true,
        },
      });
      await act(async () => pressEnter());
      await switchSession('session-b');
      await importFile('paste', file('new.txt'));
      await act(async () => accepted.resolve(true));
      expect(renderer!.root.findAllByProps({ 'data-composer-attachments': true })).toHaveLength(1);
      expect(onInputChange).not.toHaveBeenCalled();
    }
  );
});

describe('composer dictation setting', () => {
  it('keeps the mic visible and explains how to enable dictation before starting it', async () => {
    const start = vi.fn().mockResolvedValue({ ok: true, transcript: 'Enabled words' });
    const dispatchSettings = vi.spyOn(window, 'dispatchEvent');
    Object.assign(window, { electronAPI: { voiceInput: { start } } });
    await setDictationEnabled(false);
    const { onInputChange } = await mount({ input: '' });
    expect(renderer!.root.findAllByProps({ 'data-composer-action': 'voice-chat' })).toHaveLength(0);
    await clickVoice();
    const mic = renderer!.root.findByProps({ 'data-composer-action': 'voice' });
    expect(mic.props.title).toBe('Click to dictate');
    expect(dispatchSettings).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'oria:open-voice-dictation-settings' })
    );
    expect(renderer!.root.findByProps({ 'data-composer-action': 'send' }).props.disabled).toBe(
      true
    );
    expect(start).not.toHaveBeenCalled();
    await setDictationEnabled(true);
    expect(renderer!.root.findAllByProps({ 'data-composer-action': 'voice-chat' })).toHaveLength(1);
    await clickVoice();
    expect(onInputChange).toHaveBeenCalledExactlyOnceWith('Enabled words');
  });

  it('aborts browser recording on a live settings toggle and ignores late transcripts', async () => {
    const recognition = {
      start: vi.fn(),
      stop: vi.fn(),
      abort: vi.fn(),
      onresult: null as null | ((event: unknown) => void),
    };
    Object.assign(window, {
      SpeechRecognition: function () {
        return recognition;
      },
    });
    const { onInputChange } = await mount();
    await clickVoice();
    expect(recognition.start).toHaveBeenCalledOnce();
    const lateResult = recognition.onresult!;
    await setDictationEnabled(false);
    expect(recognition.abort).toHaveBeenCalledOnce();
    await act(async () =>
      lateResult({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: 'Late words' } }],
      })
    );
    expect(onInputChange).not.toHaveBeenCalled();
    expect(renderer!.root.findAllByProps({ 'aria-label': 'Dictation status' })).toHaveLength(0);
  });

  it('cancels active native recording and discards its late completion when disabled', async () => {
    let finish!: (result: { ok: boolean; transcript: string }) => void;
    const start = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const cancel = vi.fn().mockResolvedValue(undefined);
    Object.assign(window, { electronAPI: { voiceInput: { start, cancel } } });
    const { onInputChange } = await mount();
    await clickVoice();
    expect(start).toHaveBeenCalledOnce();
    await setDictationEnabled(false);
    expect(cancel).toHaveBeenCalledOnce();
    await act(async () => finish({ ok: true, transcript: 'Late native words' }));
    expect(onInputChange).not.toHaveBeenCalled();
  });

  it('does not start native recording after being disabled during the availability check', async () => {
    let available!: (value: boolean) => void;
    const start = vi.fn();
    Object.assign(window, {
      electronAPI: {
        voiceInput: {
          start,
          isAvailable: () =>
            new Promise((resolve) => {
              available = resolve;
            }),
        },
      },
    });
    await mount();
    await clickVoice();
    await setDictationEnabled(false);
    await act(async () => available(true));
    expect(start).not.toHaveBeenCalled();
  });

  it('releases endpoint recording resources and suppresses transcription when disabled', async () => {
    const stopTrack = vi.fn();
    const transcribe = vi.fn();
    const recorder = {
      start: vi.fn(),
      stop: vi.fn(),
      mimeType: 'audio/webm',
      onstop: null as null | (() => void),
      ondataavailable: null,
      onerror: null,
    };
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }),
      },
    });
    vi.stubGlobal('MediaRecorder', function () {
      return recorder;
    });
    Object.assign(window, { electronAPI: { voiceInput: { transcribe } } });
    const { onInputChange } = await mount({
      voice: {
        endpoint: 'https://speech.example/v1/audio/transcriptions',
        model: 'whisper',
        apiKey: '',
        deviceId: '',
      },
    });
    await clickVoice();
    expect(recorder.start).toHaveBeenCalledOnce();
    const lateStop = recorder.onstop!;
    await setDictationEnabled(false);
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(stopTrack).toHaveBeenCalledOnce();
    await act(async () => lateStop());
    expect(transcribe).not.toHaveBeenCalled();
    expect(onInputChange).not.toHaveBeenCalled();
  });
});

describe('composer attachment import feedback', () => {
  it.each(['drop', 'paste'] as const)('announces unsuccessful %s imports inline', async (entry) => {
    Object.assign(window, {
      electronAPI: {
        filesystem: {
          saveClipboardFile: async () => ({ success: false, error: 'Storage is full.' }),
        },
      },
    });
    const { onInputChange } = await mount();
    await importFile(entry);
    const alert = renderer!.root.findByProps({ role: 'alert' });
    expect(alert.props['aria-atomic']).toBe('true');
    expect(renderedText(alert)).toContain(
      'notes.txt · Could not add the attachment. Check the file and try again.'
    );
    expect(renderedText(alert)).not.toContain('Storage is full.');
    expect(renderedText(alert)).toContain('notes.txt');
    expect(onInputChange).not.toHaveBeenCalled();
  });

  it.each(['drop', 'paste'] as const)('announces exceptions from %s imports', async (entry) => {
    Object.assign(window, {
      electronAPI: {
        filesystem: {
          saveClipboardFile: async () => {
            throw new Error('File could not be saved.');
          },
        },
      },
    });
    await mount();
    await importFile(entry);
    expect(renderedText(renderer!.root.findByProps({ role: 'alert' }))).toContain(
      'notes.txt · Could not add the attachment. Check the file and try again.'
    );
    expect(renderedText(renderer!.root.findByProps({ role: 'alert' }))).not.toContain(
      'File could not be saved.'
    );
  });

  it('clears a previous failure after a successful retry and submits the imported attachment', async () => {
    Object.assign(window, {
      electronAPI: {
        filesystem: {
          saveClipboardFile: vi
            .fn()
            .mockResolvedValueOnce({ success: false })
            .mockResolvedValueOnce({ success: true, filePath: '/attachments/notes.txt' }),
        },
      },
    });
    const { onInputChange, onSend } = await mount();
    await importFile('drop');
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
    await importFile('paste');
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(JSON.stringify(renderer!.toJSON())).toContain('notes.txt');
    await act(async () =>
      renderer!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() })
    );
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, ['/attachments/notes.txt']);
    expect(onInputChange).not.toHaveBeenCalled();
  });

  it('announces missing import support instead of silently dropping the attachment', async () => {
    await mount({ language: 'zh' });
    await importFile('paste');
    const alert = renderer!.root.findByProps({ role: 'alert' });
    expect(renderedText(alert)).toContain('附件');
    expect(renderedText(alert)).toContain('notes.txt');
  });

  it('reports unreadable file contents before importing', async () => {
    const saveClipboardFile = vi.fn();
    Object.assign(window, { electronAPI: { filesystem: { saveClipboardFile } } });
    await mount();
    await importFile('paste', {
      name: 'unreadable.txt',
      arrayBuffer: async () => {
        throw new Error('Unable to read contents.');
      },
    } as unknown as File);
    expect(renderedText(renderer!.root.findByProps({ role: 'alert' }))).toContain(
      'unreadable.txt · Could not add the attachment. Check the file and try again.'
    );
    expect(renderedText(renderer!.root.findByProps({ role: 'alert' }))).not.toContain(
      'Unable to read contents.'
    );
    expect(saveClipboardFile).not.toHaveBeenCalled();
  });

  it('preserves successful imports from a batch that also contains a failure', async () => {
    Object.assign(window, {
      electronAPI: {
        filesystem: {
          saveClipboardFile: vi
            .fn()
            .mockResolvedValueOnce({ success: false, error: 'Rejected attachment.' })
            .mockResolvedValueOnce({ success: true, filePath: '/attachments/good.txt' }),
        },
      },
    });
    const { onSend } = await mount();
    await act(async () => {
      renderer!.root.findByProps({ 'data-task-canvas-composer': 'true' }).props.onDrop({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        dataTransfer: { files: [file('bad.txt'), file('good.txt')], getData: () => '' },
      });
    });
    expect(renderedText(renderer!.root.findByProps({ role: 'alert' }))).toContain('bad.txt');
    await act(async () =>
      renderer!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() })
    );
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, ['/attachments/good.txt']);
  });

  it('handles file-picker errors and clears them after a successful selection', async () => {
    Object.assign(window, {
      electronAPI: {
        filesystem: {
          selectFiles: vi
            .fn()
            .mockRejectedValueOnce(new Error('Selection failed.'))
            .mockResolvedValueOnce([{ id: '/attachments/selected.txt', filename: 'selected.txt' }]),
        },
      },
    });
    const { onSend } = await mount();
    const select = async () =>
      act(async () => {
        vi.mocked(InputToolbar).mock.lastCall![0].onSelectFiles();
      });
    await select();
    expect(renderedText(renderer!.root.findByProps({ role: 'alert' }))).toContain(
      'Could not add the attachment. Check the file and try again.'
    );
    expect(renderedText(renderer!.root.findByProps({ role: 'alert' }))).not.toContain(
      'Selection failed.'
    );
    await select();
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    await act(async () =>
      renderer!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() })
    );
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, ['/attachments/selected.txt']);
  });
});
