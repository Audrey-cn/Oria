import { readFileSync } from 'node:fs';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import { ComposerIdentityControls } from '../../src/modules/oria-shell/components/ComposerIdentityControls';

vi.mock('../../src/shared/ui/model-selector/ModelSelector', () => ({
  ModelSelector: () => <button type="button">Model</button>,
}));
vi.mock('../../src/features/permission-settings', () => ({
  RunModeSelector: () => <button type="button">Run mode</button>,
}));
let rewriteEnabled = false;
let dictationEnabled = false;
vi.mock('../../src/stores/useAppStore', () => ({
  useAppStore: (selector: (state: { settings: object }) => unknown) =>
    selector({
      settings: {
        composerTabRewriteEnabled: rewriteEnabled,
        voiceDictationEnabled: dictationEnabled,
      },
    }),
}));

const mountedRoots: Array<{ root: Root; host: HTMLDivElement }> = [];

afterEach(async () => {
  for (const { root, host } of mountedRoots.splice(0)) {
    await act(async () => root.unmount());
    host.remove();
  }
  rewriteEnabled = false;
  dictationEnabled = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mountComposer(overrides: Partial<ComponentProps<typeof InputArea>> = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mountedRoots.push({ root, host });
  const onInputChange = vi.fn((input: string) => {
    props.input = input;
    root.render(<InputArea {...props} />);
  });
  const props: ComponentProps<typeof InputArea> = {
    sessionId: 'compact-composer-regression',
    input: '',
    isResponding: false,
    modelProvider: 'ollama',
    modelName: 'qwen2.5',
    mode: 'act',
    runMode: 'standard',
    language: 'en',
    hasMessages: true,
    agentStatus: 'configured',
    capabilities: { runningSubmit: 'queue', attachments: true, goal: false },
    onInputChange,
    onSend: vi.fn(async () => true),
    onOpenSettings: vi.fn(),
    onStop: vi.fn(),
    onSteer: vi.fn(),
    ...overrides,
  };
  const update = async (next: Partial<typeof props>) => {
    Object.assign(props, next);
    await act(async () => root.render(<InputArea {...props} />));
  };
  const click = async (selector: string) => {
    const button = host.querySelector<HTMLButtonElement>(selector);
    expect(button, selector).not.toBeNull();
    await act(async () => button!.click());
  };
  await update({});
  return { host, props, update, click, onInputChange };
}

function installBrowserRecognition() {
  const recognitions: RecognitionStub[] = [];
  class RecognitionStub {
    continuous = false;
    interimResults = true;
    lang = '';
    onresult: ((event: { resultIndex: number; results: object[] }) => void) | null = null;
    onerror: ((event: { error?: string }) => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn();
    stop = vi.fn(() => this.onend?.());
    abort = vi.fn();
    constructor() {
      recognitions.push(this);
    }
  }
  vi.stubGlobal('electronAPI', undefined);
  vi.stubGlobal('SpeechRecognition', RecognitionStub);
  return recognitions;
}

describe('compact composer integration', () => {
  it('keeps the actual Workspace selector compact inside the empty-state cradle', async () => {
    const onCancelDraft = vi.fn();
    const { host, click } = await mountComposer({
      hasMessages: false,
      onCancelDraft,
      identityControls: (
        <ComposerIdentityControls
          language="en"
          editable
          authorityKey="compact-draft"
          selectedWorkspace={null}
          workspaces={[]}
          onSelectWorkspace={vi.fn()}
          onAddProject={vi.fn()}
        />
      ),
    });
    const cradleRow = host.querySelector<HTMLElement>('[data-composer-identity-controls]')!;
    const selectors = cradleRow.querySelector<HTMLElement>('[data-oria-core-composer-identity]')!;
    const indexCss = readFileSync('src/index.css', 'utf8');
    const cradleRules = [
      indexCss.match(/\.obsidian-composer-identity\s*\{[^}]*\}/u)?.[0],
      indexCss.match(
        /\.obsidian-composer-identity \[data-oria-core-composer-identity\]\s*\{[^}]*\}/u
      )?.[0],
    ];
    expect(cradleRules.every(Boolean)).toBe(true);
    const stylesheet = document.createElement('style');
    stylesheet.textContent = cradleRules.join('\n');
    host.prepend(stylesheet);
    for (const row of [cradleRow, selectors]) {
      expect(row.classList.contains('gap-2')).toBe(true);
      expect(row.classList.contains('justify-start')).toBe(true);
      expect(row.classList.contains('justify-between')).toBe(false);
      expect(getComputedStyle(row).gap).toBe('8px');
      expect(getComputedStyle(row).justifyContent).toBe('flex-start');
    }
    expect(selectors.classList.contains('flex-initial')).toBe(true);
    expect(getComputedStyle(selectors).flexGrow).toBe('0');
    expect(selectors.querySelectorAll('button')).toHaveLength(1);
    expect(selectors.querySelector('[data-oria-core-agent-trigger]')).toBeNull();

    await click('[data-composer-cancel-draft]');
    expect(onCancelDraft).toHaveBeenCalledOnce();
  });

  it('presses Tab to request a real LLM rewrite without sending the message', async () => {
    vi.useFakeTimers();
    rewriteEnabled = true;
    const rewriteComposerPrompt = vi.fn(async () => ({
      suggestion: 'Please fix the current issue.',
    }));
    vi.stubGlobal('electronAPI', {
      oriaCore: { rewriteComposerPrompt, cancelComposerRewrite: vi.fn(async () => {}) },
    });
    const { host, props } = await mountComposer({ input: 'fix issue', hasMessages: false });
    const textarea = host.querySelector('textarea')!;
    await act(async () =>
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      )
    );
    expect(rewriteComposerPrompt).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('fix issue');
    expect(host.querySelector('[data-composer-rewrite-preview]')?.textContent).toContain(
      'Please fix the current issue.'
    );
    await act(async () =>
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      )
    );
    expect(textarea.value).toBe('Please fix the current issue.');
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('uses a single primary action as focus, draft and running state change', async () => {
    dictationEnabled = true;
    const { host, update } = await mountComposer();
    const action = (name: string) => host.querySelector(`[data-composer-action="${name}"]`);
    const textarea = host.querySelector('textarea')!;
    expect(action('voice-chat')).toBeTruthy();
    expect(action('send')).toBeNull();
    await act(async () => textarea.focus());
    expect(action('voice-chat')).toBeNull();
    expect(action('send')).toHaveProperty('disabled', true);
    await act(async () => textarea.blur());
    expect(action('voice-chat')).toBeTruthy();
    await update({ isResponding: true, input: 'Follow up' });
    expect(action('send')).toBeNull();
    expect(action('queue')).toBeTruthy();
    expect(action('steer')).toBeTruthy();
    expect(action('stop')).toBeTruthy();
  });

  it.each(['native', 'browser'] as const)(
    'submits one final %s hands-free transcript through the composer',
    async (backend) => {
      dictationEnabled = true;
      const recognitions = installBrowserRecognition();
      if (backend === 'native') {
        vi.stubGlobal('electronAPI', {
          voiceInput: { start: async () => ({ ok: true, transcript: '  Spoken prompt  ' }) },
        });
      }
      const { props, click } = await mountComposer();
      await click('[data-composer-action="voice-chat"]');
      if (backend === 'browser') {
        await act(async () => {
          recognitions[0].onresult?.({
            resultIndex: 0,
            results: [{ isFinal: true, 0: { transcript: '  Spoken prompt  ' } }],
          });
          recognitions[0].onend?.();
        });
      }
      expect(props.onSend).toHaveBeenCalledExactlyOnceWith(
        undefined,
        [],
        undefined,
        'Spoken prompt'
      );
    }
  );

  it.each(['success', 'failure', 'early failure'] as const)(
    'stops native hands-free voice only once and fences late results on %s',
    async (outcome) => {
      dictationEnabled = true;
      let available!: (value: boolean) => void;
      let finish!: (value: { ok: true; transcript: string }) => void;
      let preview!: (value: { requestId: string; text: string }) => void;
      const unsubscribe = vi.fn();
      const startWithPreview = vi.fn((_id: string) => new Promise((done) => (finish = done)));
      const stop = vi.fn(async () => {
        if (outcome !== 'success') throw new Error('Stop failed');
      });
      const cancel = vi.fn(async () => {});
      vi.stubGlobal('electronAPI', {
        voiceInput: {
          isAvailable: () => new Promise((done) => (available = done)),
          start: vi.fn(),
          startWithPreview,
          onPreview: (listener: typeof preview) => {
            preview = listener;
            return unsubscribe;
          },
          stop,
          cancel,
        },
      });
      const { host, click, props, onInputChange } = await mountComposer();
      await click('[data-composer-action="voice-chat"]');
      if (outcome === 'early failure') await click('[data-composer-action="voice"]');
      await act(async () => available(true));
      expect(startWithPreview).toHaveBeenCalledOnce();
      if (outcome !== 'early failure') {
        const requestId = startWithPreview.mock.calls[0][0];
        await act(async () => preview({ requestId, text: 'Never submit this preview' }));
        await click('[data-composer-action="voice"]');
        if (outcome === 'success') await click('[data-composer-action="voice"]');
      }
      expect(stop).toHaveBeenCalledOnce();
      expect(onInputChange).not.toHaveBeenCalled();
      expect(props.onSend).not.toHaveBeenCalled();
      await act(async () => finish({ ok: true, transcript: 'Final words' }));
      expect(unsubscribe).toHaveBeenCalledOnce();
      if (outcome === 'success') {
        expect(cancel).not.toHaveBeenCalled();
        expect(props.onSend).toHaveBeenCalledExactlyOnceWith(
          undefined,
          [],
          undefined,
          'Final words'
        );
      } else {
        expect(cancel).toHaveBeenCalledOnce();
        expect(onInputChange).not.toHaveBeenCalled();
        expect(props.onSend).not.toHaveBeenCalled();
        expect(host.querySelector('[data-voice-state="error"]')).not.toBeNull();
      }
    }
  );

  it('starts native dictation from the waveform and appends its result to the current draft', async () => {
    dictationEnabled = true;
    let finish!: (result: { ok: boolean; transcript: string }) => void;
    const start = vi.fn(
      () =>
        new Promise<{ ok: boolean; transcript: string }>((resolve) => {
          finish = resolve;
        })
    );
    const isAvailable = vi.fn(async () => true);
    vi.stubGlobal('electronAPI', { voiceInput: { start, isAvailable } });
    const { host, props, update, click, onInputChange } = await mountComposer();

    await click('[data-composer-action="voice-chat"]');
    expect(isAvailable).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
    expect(
      host.querySelector('[data-composer-action="voice-chat"]')?.getAttribute('aria-pressed')
    ).toBe('true');

    // A user can keep typing while native recognition is pending. Its final
    // transcript must append to that current draft instead of replacing it.
    await update({ input: 'Keep this draft.' });
    await act(async () => finish({ ok: true, transcript: '  Add   this transcript.  ' }));
    expect(onInputChange).toHaveBeenCalledExactlyOnceWith('Keep this draft. Add this transcript.');
    expect(host.querySelector('textarea')?.value).toBe('Keep this draft. Add this transcript.');
    expect(host.querySelector('[data-composer-primary-state="send"]')).not.toBeNull();
    expect(host.querySelector('[data-composer-action="voice-chat"]')).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('uses continuous browser recognition for waveform input and one-shot recognition for the mic', async () => {
    dictationEnabled = true;
    const recognitions = installBrowserRecognition();
    const { host, props, click } = await mountComposer();

    await click('[data-composer-action="voice-chat"]');
    expect(recognitions).toHaveLength(1);
    expect(recognitions[0].start).toHaveBeenCalledOnce();
    expect(recognitions[0].continuous).toBe(true);
    expect(recognitions[0].interimResults).toBe(false);
    expect(recognitions[0].lang).toBe('en-US');
    await click('[data-composer-action="voice-chat"]');
    expect(recognitions[0].stop).toHaveBeenCalledOnce();

    await click('[data-composer-action="voice"]');
    expect(recognitions).toHaveLength(2);
    expect(recognitions[1].start).toHaveBeenCalledOnce();
    expect(recognitions[1].continuous).toBe(false);
    await act(async () => {
      recognitions[1].onresult?.({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: 'Browser dictation' } }],
      });
      recognitions[1].onend?.();
    });
    expect(host.querySelector('textarea')?.value).toBe('Browser dictation');
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it.each(['manual', 'automatic'])(
    'aborts browser voice on %s stop failure without submitting',
    async (mode) => {
      dictationEnabled = true;
      const recognitions = installBrowserRecognition();
      const { host, click, props, onInputChange } = await mountComposer();
      await click('[data-composer-action="voice-chat"]');
      const recognition = recognitions[0];
      recognition.stop.mockImplementationOnce(() => {
        throw new Error('Stop failed');
      });
      const end = recognition.onend!;
      if (mode === 'manual') await click('[data-composer-action="voice"]');
      else
        await act(async () =>
          recognition.onresult!({
            resultIndex: 0,
            results: [{ isFinal: true, 0: { transcript: 'Do not submit' } }],
          })
        );
      expect(recognition.abort).toHaveBeenCalledOnce();
      await act(async () => end());
      expect(host.querySelector('[data-voice-state="error"]')).not.toBeNull();
      expect(onInputChange).not.toHaveBeenCalled();
      expect(props.onSend).not.toHaveBeenCalled();
      await click('[data-composer-action="voice-chat"]');
      expect(recognitions).toHaveLength(2);
    }
  );

  it('aborts browser dictation on conversation change and fences queued callbacks from newer captures', async () => {
    dictationEnabled = true;
    const recognitions = installBrowserRecognition();
    const { host, update, click, onInputChange } = await mountComposer({ sessionId: 'voice-A' });
    await click('[data-composer-action="voice-chat"]');
    const previous = recognitions[0];
    const stale = {
      result: previous.onresult!,
      end: previous.onend!,
      error: previous.onerror!,
    };

    await update({ sessionId: 'voice-B', input: 'Keep conversation B draft.' });
    expect(previous.abort).toHaveBeenCalledOnce();
    expect(previous.onresult).toBeNull();
    expect(previous.onend).toBeNull();
    expect(previous.onerror).toBeNull();
    await act(async () => {
      stale.result({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: 'Old conversation transcript' } }],
      });
      stale.end();
      stale.error({ error: 'not-allowed' });
    });
    expect(host.querySelector('textarea')?.value).toBe('Keep conversation B draft.');
    expect(onInputChange).not.toHaveBeenCalled();
    expect(host.querySelector('[data-composer-voice-status]')).toBeNull();
    expect(host.querySelector('[data-composer-action="voice"]')?.getAttribute('aria-pressed')).toBe(
      'false'
    );

    await update({ input: '' });
    await click('[data-composer-action="voice-chat"]');
    const current = recognitions[1];
    const listeningStatus = host.querySelector('[data-composer-voice-status]')?.textContent;
    expect(current.start).toHaveBeenCalledOnce();
    expect(current.continuous).toBe(true);
    const expectCurrentCapture = () => {
      expect(host.querySelector('textarea')?.value).toBe('');
      expect(onInputChange).not.toHaveBeenCalled();
      expect(
        host.querySelector('[data-composer-action="voice"]')?.getAttribute('aria-pressed')
      ).toBe('true');
      expect(
        host.querySelector('[data-composer-action="voice-chat"]')?.getAttribute('aria-pressed')
      ).toBe('true');
      expect(
        host.querySelector('[data-composer-voice-status]')?.getAttribute('data-voice-state')
      ).toBe('listening');
      expect(host.querySelector('[data-composer-voice-status]')?.textContent).toBe(listeningStatus);
    };
    await act(async () =>
      stale.result({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: 'A delayed transcript' } }],
      })
    );
    expectCurrentCapture();
    await act(async () => stale.end());
    expectCurrentCapture();
    await act(async () => stale.error({ error: 'not-allowed' }));
    expectCurrentCapture();

    const stoppedResult = current.onresult!;
    await click('[data-composer-action="voice"]');
    expect(current.stop).toHaveBeenCalledOnce();
    expect(current.onresult).toBeNull();
    expect(current.onend).toBeNull();
    expect(current.onerror).toBeNull();
    await act(async () =>
      stoppedResult({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: 'A result queued before stop' } }],
      })
    );
    expect(host.querySelector('textarea')?.value).toBe('');
    expect(onInputChange).not.toHaveBeenCalled();
    expect(host.querySelector('[data-composer-action="voice"]')?.getAttribute('aria-pressed')).toBe(
      'false'
    );
    expect(recognitions).toHaveLength(2);
  });

  it('switches text and attachment-only drafts to send, with removable attachments above the input', async () => {
    dictationEnabled = true;
    const selectFiles = vi.fn(async () => [{ id: 'sha256:report', filename: 'report.pdf' }]);
    vi.stubGlobal('electronAPI', { filesystem: { selectFiles } });
    const onSend = vi.fn(async () => false);
    const { host, update, click } = await mountComposer({ onSend });
    expect(host.querySelector('[data-composer-attachments]')).toBeNull();
    expect(host.querySelector('[data-composer-action="voice-chat"]')).not.toBeNull();

    await update({ input: 'A text draft' });
    expect(host.querySelector('[data-composer-primary-state="send"]')).not.toBeNull();
    expect(host.querySelector('[data-composer-action="voice-chat"]')).toBeNull();
    await update({ input: '' });
    expect(host.querySelector('[data-composer-action="voice-chat"]')).not.toBeNull();

    await click('[data-composer-action="attach"]');
    await click('[data-composer-add-files]');
    expect(selectFiles).toHaveBeenCalledOnce();
    const attachments = host.querySelector('[data-composer-attachments]')!;
    const textarea = host.querySelector('textarea')!;
    expect(attachments.textContent).toContain('report.pdf');
    expect(
      attachments.compareDocumentPosition(textarea) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(host.querySelector('[data-composer-primary-state="send"]')).not.toBeNull();
    expect(host.querySelector('[data-composer-action="voice-chat"]')).toBeNull();
    await click('[data-composer-action="send"]');
    expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, ['sha256:report']);

    await click('[aria-label="Remove attachment report.pdf"]');
    expect(host.querySelector('[data-composer-attachments]')).toBeNull();
    expect(host.querySelector('[data-composer-action="send"]')).toBeNull();
    expect(host.querySelector('[data-composer-primary-state="voice"]')).not.toBeNull();
  });

  it('keeps permissions clickable in the empty tray and the populated toolbar', async () => {
    const modelClicked = vi.fn();
    const permissionClicked = vi.fn();
    const identityClicked = vi.fn();
    const { host, props, update, click } = await mountComposer({
      hasMessages: false,
      identityControls: (
        <button type="button" data-test-identity onClick={identityClicked}>
          Workspace
        </button>
      ),
      modelSelector: (
        <button type="button" data-test-model onClick={modelClicked}>
          Model
        </button>
      ),
      permissionControl: (
        <button type="button" data-test-permission onClick={permissionClicked}>
          Permissions
        </button>
      ),
    });

    for (const hasMessages of [false, true]) {
      await update({ hasMessages });
      const card = host.querySelector('[data-task-canvas-composer]')!;
      const toolbar = card.querySelector('.obsidian-composer-toolbar')!;
      expect(card.querySelectorAll('.obsidian-composer-toolbar')).toHaveLength(1);
      expect(toolbar.querySelector('.obsidian-composer-controls [data-test-model]')).not.toBeNull();
      expect(
        Boolean(toolbar.querySelector('.obsidian-composer-actions [data-test-permission]'))
      ).toBe(hasMessages);
      expect(
        card.querySelector('textarea')!.compareDocumentPosition(toolbar) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      await click('[data-test-model]');
      await click('[data-test-permission]');
      if (!hasMessages) {
        const identity = host.querySelector('[data-composer-identity-controls]')!;
        expect(card.contains(identity)).toBe(false);
        expect(identity.querySelector('[data-test-model]')).toBeNull();
        expect(identity.querySelector('[data-test-permission]')).not.toBeNull();
        await click('[data-test-identity]');
      } else {
        expect(host.querySelector('[data-composer-identity-controls]')).toBeNull();
      }
    }
    expect(modelClicked).toHaveBeenCalledTimes(2);
    expect(permissionClicked).toHaveBeenCalledTimes(2);
    expect(identityClicked).toHaveBeenCalledOnce();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('grows the textarea to its content up to 300px and shrinks back to 26px on clear', async () => {
    const { host, update } = await mountComposer();
    const textarea = host.querySelector('textarea')!;
    expect(textarea.rows).toBe(1);
    expect(textarea.style.height).toBe('26px');
    let contentHeight = 104;
    Object.defineProperty(textarea, 'scrollHeight', {
      configurable: true,
      // A previous explicit height can keep scrollHeight expanded. Measuring
      // with height:auto is necessary before both growth and shrinkage.
      get: () => (textarea.style.height === 'auto' ? contentHeight : 500),
    });
    await update({ input: 'First line\nSecond line\nThird line\nFourth line' });
    expect(textarea.style.height).toBe('104px');
    contentHeight = 500;
    await update({ input: 'A long draft\n'.repeat(25) });
    expect(textarea.style.height).toBe('300px');
    contentHeight = 0;
    await update({ input: '' });
    expect(textarea.style.height).toBe('26px');
  });
});

it('shows the elevated permission warning and opens controls below 640px', async () => {
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 639,
    height: 100,
    top: 0,
    left: 0,
    right: 639,
    bottom: 100,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  try {
    const { host, click } = await mountComposer({
      permissionWarning: true,
      permissionControl: <button type="button">Permissions</button>,
      identityControls: <button type="button">Workspace</button>,
    });
    expect(host.querySelector('[data-composer-permission-warning]')?.textContent).toContain(
      'Elevated access'
    );
    expect(host.querySelector('[data-composer-controls-sheet]')).toBeNull();
    await click('[data-composer-compact-trigger]');
    expect(host.querySelector('[data-composer-controls-sheet]')?.textContent).toContain(
      'Permissions'
    );
    expect(host.querySelector('[data-composer-controls-sheet]')?.textContent).toContain(
      'Workspace'
    );
  } finally {
    rect.mockRestore();
  }
});
