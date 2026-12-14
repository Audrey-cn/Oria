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
import {
  BotConversationPane,
  botComposerDrafts,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import {
  CHIEF_COLLAB_PREFS_STORAGE_KEY,
  dismissBotGuidedOnboarding,
  resetBotGuidedOnboarding,
} from '../../src/modules/bot-shell/model/botGuidedOnboarding';
import { useBotVoiceChat } from '../../src/modules/bot-shell/hooks/useBotVoiceChat';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import { useAppStore } from '../../src/stores/useAppStore';

const initialSettings = useAppStore.getState().settings;
function settings(patch: Partial<typeof initialSettings>) {
  act(() => useAppStore.setState({ settings: { ...useAppStore.getState().settings, ...patch } }));
}
function controller(id: string, sessionId = `${id}-session`): BotShellController {
  return {
    selectedBot: {
      id,
      profile: id,
      displayName: id,
      subtitle: '',
      updatedAt: null,
      running: false,
      kind: 'direct',
      linkedSessionCount: 1,
      linkedRoutineCount: 0,
    },
    cards: [],
    allCards: [],
    totalBots: 1,
    selectedProfile: id,
    activeSessionId: sessionId,
    activeSessionEpoch: 0,
    activeHistoryPrefetched: false,
    workspace: null,
    search: '',
    scope: 'all',
    loading: false,
    running: false,
    error: null,
    creating: false,
    canCreateBot: false,
    drawerTab: null,
    thread: {
      messages: [],
      draft: '',
      running: false,
      loading: false,
      loaded: true,
      revision: 0,
      error: null,
    },
    info: { loading: false, memory: null, memories: null, routines: null, errors: {} },
    archives: [],
    modelState: {
      catalog: null,
      selection: null,
      loading: false,
      saving: false,
      error: null,
      feedback: null,
      confirmation: null,
    },
    sendPrompt: vi.fn(async () => true),
    selectProfile: vi.fn(),
    selectBot: vi.fn(),
    setScope: vi.fn(),
    setSearch: vi.fn(),
    refresh: vi.fn(async () => {}),
    retryConversation: vi.fn(),
    stopTurn: vi.fn(async () => {}),
    createBot: vi.fn(async () => false),
    setDrawerTab: vi.fn(),
    updateBotAppearance: vi.fn(),
    randomizeBotAppearance: vi.fn(),
    setBotModel: vi.fn(async () => false),
  };
}
const input = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;

describe('Chief Bot first-run guided onboarding & slim empty state', () => {
  it.each([
    ['en', 'Setup 1 / 4', 'Describe your recurring workflow (optional)', 'Ask Oria to plan'],
    ['zh', '初始配置 1 / 4', '描述你的高频工作流（选填）', '发给 Oria 规划'],
  ] as const)(
    'submits a bounded custom team-planning prompt from Step 1 (%s)',
    async (language, stepLabel, inputLabel, submitLabel) => {
      const c = controller('default');
      c.allCards = [c.selectedBot!];
      render(<BotConversationPane language={language} controller={c} />);

      expect(screen.getByText(stepLabel)).toBeTruthy();
      expect(document.querySelector('.bot-team-starter')).toBeNull();
      expect(document.querySelector('.local-example')).toBeNull();

      fireEvent.change(screen.getByRole('textbox', { name: inputLabel }), {
        target: { value: 'weekly product research' },
      });
      fireEvent.click(screen.getByRole('button', { name: submitLabel }));

      await waitFor(() => expect(c.sendPrompt).toHaveBeenCalledOnce());
      expect(vi.mocked(c.sendPrompt).mock.calls[0]?.[0]).toContain('weekly product research');
    }
  );

  it('keeps guided onboarding off specialist conversations and established teams, showing the slim 3-pill empty state', () => {
    const chief = controller('default');
    const specialist = controller('research');
    chief.allCards = [chief.selectedBot!, specialist.selectedBot!];

    const view = render(<BotConversationPane language="en" controller={specialist} />);
    expect(screen.queryByText('Setup 1 / 4')).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Try a prompt' })).getAllByRole('button')
    ).toHaveLength(3);
    expect(document.querySelector('.local-example')).toBeNull();

    view.rerender(<BotConversationPane language="en" controller={chief} />);
    expect(screen.queryByText('Setup 1 / 4')).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Try a prompt' })).getAllByRole('button')
    ).toHaveLength(3);
    expect(document.querySelector('.local-example')).toBeNull();
  });

  it('returns Chief to the slim 3-pill empty state once onboarding is dismissed', () => {
    dismissBotGuidedOnboarding();
    const chief = controller('default');
    chief.allCards = [chief.selectedBot!];
    render(<BotConversationPane language="zh" controller={chief} />);

    expect(screen.queryByText('初始配置 1 / 4')).toBeNull();
    const starters = screen.getByRole('group', { name: '试试这样问' });
    expect(within(starters).getAllByRole('button')).toHaveLength(3);
    expect(document.querySelector('.bot-team-starter')).toBeNull();
    expect(document.querySelector('.local-example')).toBeNull();
  });
});

describe('Bot conversation header controls', () => {
  it('keeps the drawer and one-click Inspect in the conversation actions', () => {
    const c = controller('alpha');
    const inspect = vi.fn();
    render(<BotConversationPane language="en" controller={c} onInspectInWorkbench={inspect} />);
    const actions = document.querySelector<HTMLElement>('.bot-header-actions')!;
    const buttons = within(actions).getAllByRole('button');
    expect(buttons).toHaveLength(3);
    expect(buttons[0].hasAttribute('data-gateway-status-trigger')).toBe(true);
    expect(buttons[2].hasAttribute('data-bot-drawer-toggle')).toBe(true);
    expect(buttons[2].querySelector('.lucide-panel-right')).toBeTruthy();
    const inspectButton = within(actions).getByRole('button', { name: 'Inspect in Workbench' });
    expect(inspectButton.getAttribute('data-bot-topbar-inspect')).toBe('true');
    expect(inspectButton.getAttribute('title')).toBe('Inspect in Workbench');
    fireEvent.click(inspectButton);
    expect(inspect).toHaveBeenCalledExactlyOnceWith('alpha-session');
    expect(c.setDrawerTab).not.toHaveBeenCalled();
    expect(within(actions).queryByRole('button', { name: 'Task inbox' })).toBeNull();
    expect(buttons[1]).toBe(inspectButton);
    fireEvent.click(buttons[2]);
    expect(c.setDrawerTab).toHaveBeenLastCalledWith('tasks');
    expect(within(actions).queryByRole('button', { name: 'Bot settings' })).toBeNull();
  });

  it.each([
    ['en', 'Bot activity', 'Online'],
    ['zh', 'Bot 动态', '在线'],
  ] as const)('uses the centered %s identity to toggle Activity', (language, label, online) => {
    const c = controller('alpha');
    const view = render(
      <BotConversationPane language={language} controller={c} onInspectInWorkbench={vi.fn()} />
    );
    const header = document.querySelector<HTMLElement>('.bot-header')!;
    const identity = header.querySelector<HTMLButtonElement>('.bot-header-identity')!;
    expect(identity.getAttribute('title')).toBeNull();
    expect(within(header).getByRole('button', { name: label })).toBe(identity);
    expect(identity.classList.contains('bot-header-identity')).toBe(true);
    expect(within(identity).getByRole('heading', { name: 'alpha' })).toBeTruthy();
    expect(identity.querySelector('.bot-orb--header')).toBeTruthy();
    expect(within(header).queryByText(online)).toBeNull();
    expect(header.querySelector('.bot-subtitle')).toBeNull();
    expect(header.querySelector('.lucide-settings')).toBeNull();
    fireEvent.click(identity);
    expect(c.setDrawerTab).toHaveBeenLastCalledWith('tasks');
    view.rerender(
      <BotConversationPane language={language} controller={{ ...c, drawerTab: 'tasks' }} />
    );
    expect(identity.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(identity);
    expect(c.setDrawerTab).toHaveBeenLastCalledWith(null);
  });

  it('protects both the message and unsaved settings when Escape comes from the composer', async () => {
    const c = controller('alpha');
    Object.assign(window.electronAPI, {
      oriaCoreRuntime: {
        describeProfile: vi.fn(async () => ({
          name: 'alpha',
          description: '',
          soul: 'Original',
          skills: [],
          toolsets: [],
          mcpServers: [],
        })),
        configureProfile: vi.fn(),
      },
    });
    render(<BotConversationPane language="en" controller={{ ...c, drawerTab: 'settings' }} />);
    const persona = await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.change(persona, { target: { value: 'Uncommitted persona' } });
    const composer = input();
    act(() => composer.focus());
    fireEvent.change(composer, { target: { value: 'Unsent draft' } });
    fireEvent.compositionStart(composer);
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.compositionEnd(composer);
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(c.setDrawerTab).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' })
    );
    expect(persona).toHaveProperty('value', 'Uncommitted persona');
    expect(document.activeElement).toBe(composer);
    expect(composer.value).toBe('Unsent draft');
    fireEvent.keyDown(composer, { key: 'Escape' });
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard changes' })
    );
    expect(c.setDrawerTab).toHaveBeenCalledExactlyOnceWith(null);
    expect(composer.value).toBe('Unsent draft');
    expect(document.activeElement).toBe(composer);
    expect(c.sendPrompt).not.toHaveBeenCalled();
  });

  it('keeps Gateway and sidebar expansion reachable with no selected Bot', () => {
    const c = { ...controller('alpha'), selectedBot: null };
    const expand = vi.fn();
    render(
      <BotConversationPane language="zh" controller={c} sidebarCollapsed onExpandSidebar={expand} />
    );
    const header = document.querySelector<HTMLElement>('.bot-header')!;
    expect(within(header).getByRole('button', { name: /Oria Core 网关/ })).toBeTruthy();
    fireEvent.click(within(header).getByRole('button', { name: '展开侧栏' }));
    expect(expand).toHaveBeenCalledOnce();
  });
});
function endpointHarness() {
  settings({
    voiceTranscriptionEndpoint: 'https://speech.example/v1/audio/transcriptions',
    voiceTranscriptionModel: 'whisper-custom',
    voiceTranscriptionApiKey: 'test-key',
    voiceDictationDeviceId: 'mic-42',
  });
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  const getUserMedia = vi.fn(async () => stream);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  const recorders: FakeRecorder[] = [];
  class FakeRecorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      recorders.push(this);
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      if (this.state === 'inactive') throw new Error('Already stopped');
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['audio']) });
      this.onstop?.();
    }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  const voice = {
    start: vi.fn(),
    cancel: vi.fn(),
    isAvailable: vi.fn(async () => false),
    transcribe: vi.fn(async () => ({ ok: true, transcript: '  Endpoint words  ' })),
  };
  Object.assign(window.electronAPI, { voiceInput: voice });
  return {
    track,
    stream,
    getUserMedia,
    voice,
    get recorder() {
      return recorders.at(-1)!;
    },
  };
}
let sequence = 0;
beforeEach(() => {
  botComposerDrafts.clear();
  resetBotGuidedOnboarding();
  localStorage.removeItem(CHIEF_COLLAB_PREFS_STORAGE_KEY);
  settings({
    voiceDictationEnabled: true,
    voiceTranscriptionEndpoint: '',
    voiceTranscriptionModel: '',
    voiceTranscriptionApiKey: '',
    voiceDictationDeviceId: '',
  });
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} });
});
afterEach(() => {
  cleanup();
  useAppStore.setState({ settings: initialSettings });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Bot conversation drafts', () => {
  it('restores independent bot/session drafts after conversation and mode remounts', () => {
    const alpha = controller(`draft-alpha-${++sequence}`);
    const beta = controller(`draft-beta-${sequence}`);
    const first = render(<BotConversationPane language="en" controller={alpha} />);
    fireEvent.change(input(), { target: { value: 'Alpha unsent' } });
    first.rerender(<BotConversationPane language="en" controller={beta} />);
    expect(input().value).toBe('');
    fireEvent.change(input(), { target: { value: 'Beta unsent' } });
    first.rerender(<BotConversationPane language="en" controller={alpha} />);
    expect(input().value).toBe('Alpha unsent');
    first.unmount();
    const second = render(<BotConversationPane language="en" controller={beta} />);
    expect(input().value).toBe('Beta unsent');
    second.rerender(
      <BotConversationPane
        language="en"
        controller={{ ...beta, activeSessionId: 'another-session' }}
      />
    );
    expect(input().value).toBe('');
  });

  it('clears an accepted draft even when the pane unmounts before send resolves', async () => {
    const c = controller(`draft-send-${++sequence}`);
    let resolve!: (sent: boolean) => void;
    c.sendPrompt = vi.fn(
      () =>
        new Promise<boolean>((done) => {
          resolve = done;
        })
    );
    const view = render(<BotConversationPane language="en" controller={c} />);
    fireEvent.change(input(), { target: { value: 'Sent while switching' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    view.unmount();
    render(<BotConversationPane language="en" controller={c} />);
    expect(c.sendPrompt).toHaveBeenCalledOnce();
    expect(input().value).toBe('');
    await act(async () => resolve(true));
    expect(input().value).toBe('');
  });

  it('retains failed sends and newer edits when an earlier send succeeds', async () => {
    const c = controller(`draft-retry-${++sequence}`);
    c.sendPrompt = vi.fn(async () => false);
    const view = render(<BotConversationPane language="en" controller={c} />);
    fireEvent.change(input(), { target: { value: 'Retry me' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })));
    view.unmount();
    render(<BotConversationPane language="en" controller={c} />);
    expect(input().value).toBe('Retry me');
    let resolve!: (sent: boolean) => void;
    c.sendPrompt = vi.fn(
      () =>
        new Promise<boolean>((done) => {
          resolve = done;
        })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.change(input(), { target: { value: 'Newer edit' } });
    await act(async () => resolve(true));
    expect(input().value).toBe('Newer edit');
  });
});

describe('Bot dictation settings', () => {
  it('falls back to browser voice once, accepting each final index only once', async () => {
    const start = vi.fn();
    Object.assign(window.electronAPI, { voiceInput: { start, isAvailable: async () => false } });
    const recognition = {
      start: vi.fn(),
      stop: vi.fn(),
      abort: vi.fn(),
      onend: null as (() => void) | null,
      onresult: null as ((event: { resultIndex: number; results: object[] }) => void) | null,
    };
    vi.stubGlobal('SpeechRecognition', function () {
      return recognition;
    });
    const onTranscript = vi.fn(async () => {});
    const { result } = renderHook(() =>
      useBotVoiceChat({ language: 'en', enabled: true, onTranscript })
    );
    await act(async () => result.current.toggle({ handsFree: true }));
    expect(start).not.toHaveBeenCalled();
    expect(recognition.start).toHaveBeenCalledOnce();
    const final = { isFinal: true, 0: { transcript: 'again' } };
    const finish = recognition.onend!;
    await act(async () => {
      recognition.onresult!({ resultIndex: 0, results: [{ ...final, isFinal: false }] });
      recognition.onresult!({ resultIndex: 0, results: [final] });
      recognition.onresult!({ resultIndex: 0, results: [final] });
      recognition.onresult!({ resultIndex: 1, results: [final, final] });
      finish();
      finish();
    });
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('again again', true);
  });

  it('reports a browser voice constructor failure and permits a retry', async () => {
    vi.stubGlobal(
      'SpeechRecognition',
      class {
        constructor() {
          throw new Error('Permission denied');
        }
      }
    );
    const onTranscript = vi.fn(async () => {});
    const { result } = renderHook(() =>
      useBotVoiceChat({ language: 'en', enabled: true, onTranscript })
    );
    await act(async () => result.current.toggle());
    expect(result.current.error).toContain('Permission denied');
    expect(result.current.listening).toBe(false);
    Object.assign(window.electronAPI, {
      voiceInput: { start: async () => ({ ok: true, transcript: 'Recovered' }) },
    });
    await act(async () => result.current.toggle());
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('Recovered', false);
    expect(result.current.error).toBe('');
  });

  it('keeps the mic explanatory and cancels native capture when dictation is turned off', async () => {
    let resolve!: (result: { ok: boolean; transcript: string }) => void;
    const voice = {
      start: vi.fn(
        () =>
          new Promise<{ ok: boolean; transcript: string }>((done) => {
            resolve = done;
          })
      ),
      cancel: vi.fn(async () => {}),
      isAvailable: vi.fn(async () => true),
    };
    Object.assign(window.electronAPI, { voiceInput: voice });
    const c = controller(`voice-toggle-${++sequence}`);
    render(<BotConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.start).toHaveBeenCalledOnce());
    settings({ voiceDictationEnabled: false });
    const mic = screen.getByRole('button', { name: 'Start dictation' });
    expect(mic).toHaveProperty('disabled', false);
    expect(voice.cancel).toHaveBeenCalledOnce();
    const openSettings = vi.fn();
    window.addEventListener('oria:open-voice-dictation-settings', openSettings, { once: true });
    fireEvent.click(mic);
    expect(openSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(voice.start).toHaveBeenCalledOnce();
    await act(async () => resolve({ ok: true, transcript: 'Late disabled transcript' }));
    expect(c.sendPrompt).not.toHaveBeenCalled();
  });

  it('uses the configured microphone and sends endpoint/model/key with recorded audio', async () => {
    const h = endpointHarness();
    const onTranscript = vi.fn(async () => {});
    const { result } = renderHook(() =>
      useBotVoiceChat({ language: 'en', conversationId: 'endpoint', enabled: true, onTranscript })
    );
    await act(async () => result.current.toggle());
    expect(h.getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: { exact: 'mic-42' } } });
    expect(h.recorder.state).toBe('recording');
    await act(async () => result.current.toggle());
    await waitFor(() =>
      expect(onTranscript).toHaveBeenCalledExactlyOnceWith('Endpoint words', false)
    );
    expect(h.voice.transcribe).toHaveBeenCalledWith({
      audioBase64: 'YXVkaW8=',
      endpoint: 'https://speech.example/v1/audio/transcriptions',
      model: 'whisper-custom',
      apiKey: 'test-key',
    });
    expect(h.track.stop).toHaveBeenCalledOnce();
    expect(h.voice.start).not.toHaveBeenCalled();
  });

  it('keeps disabled dictation from starting at either the UI or hook', async () => {
    settings({ voiceDictationEnabled: false });
    const voice = { start: vi.fn(), isAvailable: vi.fn(async () => true) };
    Object.assign(window.electronAPI, { voiceInput: voice });
    render(<BotConversationPane language="en" controller={controller('disabled')} />);
    const mic = screen.getByRole('button', { name: 'Start dictation' }) as HTMLButtonElement;
    expect(mic.disabled).toBe(false);
    const openSettings = vi.fn();
    window.addEventListener('oria:open-voice-dictation-settings', openSettings, { once: true });
    fireEvent.click(mic);
    expect(openSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
    const { result } = renderHook(() =>
      useBotVoiceChat({ language: 'en', enabled: true, onTranscript: vi.fn(async () => {}) })
    );
    await act(async () => result.current.toggle());
    expect(result.current.error).toBe('');
    expect(voice.isAvailable).not.toHaveBeenCalled();
    expect(voice.start).not.toHaveBeenCalled();
  });

  it('releases a microphone granted after cancellation without recording or transcribing', async () => {
    const h = endpointHarness();
    let resolve!: (stream: typeof h.stream) => void;
    h.getUserMedia.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    const { result } = renderHook(() =>
      useBotVoiceChat({ language: 'en', enabled: true, onTranscript: vi.fn(async () => {}) })
    );
    act(() => {
      void result.current.toggle();
    });
    settings({ voiceDictationEnabled: false });
    await act(async () => resolve(h.stream));
    expect(h.track.stop).toHaveBeenCalledOnce();
    expect(h.recorder).toBeUndefined();
    expect(h.voice.transcribe).not.toHaveBeenCalled();
    expect(result.current.listening).toBe(false);
  });

  it.each(['disable', 'switch', 'unmount'] as const)(
    'discards an endpoint response after %s',
    async (action) => {
      const h = endpointHarness();
      let resolve!: (value: { ok: boolean; transcript: string }) => void;
      h.voice.transcribe.mockImplementation(
        () =>
          new Promise((done) => {
            resolve = done;
          })
      );
      const onTranscript = vi.fn(async () => {});
      const view = renderHook(
        ({ id }) =>
          useBotVoiceChat({ language: 'en', conversationId: id, enabled: true, onTranscript }),
        { initialProps: { id: 'before' } }
      );
      await act(async () => view.result.current.toggle());
      await act(async () => view.result.current.toggle());
      await waitFor(() => expect(h.voice.transcribe).toHaveBeenCalledOnce());
      expect(view.result.current.finishing).toBe(true);
      if (action === 'disable') settings({ voiceDictationEnabled: false });
      else if (action === 'switch') view.rerender({ id: 'after' });
      else view.unmount();
      await act(async () => resolve({ ok: true, transcript: 'Late endpoint words' }));
      expect(onTranscript).not.toHaveBeenCalled();
      expect(h.track.stop).toHaveBeenCalledOnce();
    }
  );

  it('cancels an endpoint recording when its settings change', async () => {
    const h = endpointHarness();
    const { result } = renderHook(() =>
      useBotVoiceChat({ language: 'en', enabled: true, onTranscript: vi.fn(async () => {}) })
    );
    await act(async () => result.current.toggle());
    settings({ voiceTranscriptionModel: 'another-model' });
    expect(h.recorder.state).toBe('inactive');
    expect(h.track.stop).toHaveBeenCalledOnce();
    expect(h.voice.transcribe).not.toHaveBeenCalled();
    expect(result.current.listening).toBe(false);
  });

  it('surfaces endpoint failure without silently falling back to native recognition', async () => {
    const h = endpointHarness();
    h.voice.transcribe.mockRejectedValueOnce(new Error('Endpoint failed'));
    const onTranscript = vi.fn(async () => {});
    const { result } = renderHook(() =>
      useBotVoiceChat({ language: 'en', enabled: true, onTranscript })
    );
    await act(async () => result.current.toggle());
    await act(async () => result.current.toggle());
    await waitFor(() =>
      expect(result.current.error).toBe('Voice recognition failed: Endpoint failed')
    );
    expect(result.current.finishing).toBe(false);
    expect(onTranscript).not.toHaveBeenCalled();
    expect(h.voice.start).not.toHaveBeenCalled();
  });
});

describe('Bot composer actions', () => {
  it('completes featured and live slash commands without sending the draft', async () => {
    const c = controller('slash-commands');
    let publishCatalog!: (value: {
      commands: { command: string; description: string; category: string; kind: 'command' }[];
    }) => void;
    const listSlashCommands = vi.fn(
      () =>
        new Promise<Parameters<typeof publishCatalog>[0]>((resolve) => {
          publishCatalog = resolve;
        })
    );
    Object.assign(window.electronAPI, { oriaCore: { listSlashCommands } });
    render(<BotConversationPane language="en" controller={c} />);

    fireEvent.focus(input());
    fireEvent.change(input(), { target: { value: '/' } });
    expect(screen.getAllByRole('option')[0].textContent).toContain('/plan');
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input().value).toBe('/review ');
    expect(screen.queryByRole('listbox', { name: 'Slash command menu' })).toBeNull();

    fireEvent.change(input(), { target: { value: '/st' } });
    await act(async () =>
      publishCatalog({
        commands: [
          { command: '/status', description: 'Show status', category: 'Session', kind: 'command' },
          { command: '/start', description: 'Start', category: 'Session', kind: 'command' },
        ],
      })
    );
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option').textContent).toContain('/status');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Slash command menu' })).toBeNull();
    expect(input().value).toBe('/st');
    fireEvent.change(input(), { target: { value: '/sta' } });
    fireEvent.keyDown(input(), { key: 'Tab' });
    expect(input().value).toBe('/status ');
    expect(c.sendPrompt).not.toHaveBeenCalled();
  });

  it('rewrites the Bot draft with its role, workspace, recent turns and attachment names', async () => {
    settings({ composerTabRewriteEnabled: false });
    localStorage.removeItem('oria:tab-rewrite-hint-seen:v1');
    const c = controller('Researcher');
    c.workspace = '/repos/Oria';
    c.thread.messages = [
      { id: 'old', role: 'assistant', text: 'Earlier conversation' },
      { id: 'user', role: 'user', text: 'Start the review' },
      { id: 'bot', role: 'assistant', text: 'Ready to investigate' },
    ];
    const rewriteComposerPrompt = vi.fn(async () => ({ suggestion: 'Review the attached trace.' }));
    const getStatus = vi.fn(async () => ({
      branch: 'feature/review',
      changedFiles: [],
      stagedFiles: [],
    }));
    const identity = { provider: 'test', model: 'test-model' };
    const listModelOptions = vi.fn(async () => ({
      profile: c.selectedProfile,
      sessionCurrent: identity,
      providers: [{ slug: identity.provider, configured: true, models: [identity] }],
    }));
    Object.assign(window.electronAPI, {
      oriaCore: { rewriteComposerPrompt, listModelOptions },
      gitPanel: { getStatus },
    });
    render(<BotConversationPane language="en" controller={c} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['trace'], 'trace.png', { type: 'image/png' })] },
    });
    await screen.findByRole('img', { name: 'trace.png' });
    const rawDraft = '  review the attached trace  ';
    fireEvent.change(input(), { target: { value: rawDraft } });
    fireEvent.click(await screen.findByRole('button', { name: 'Enable Tab Rewrite' }));
    expect(listModelOptions).toHaveBeenCalledWith({
      profile: c.selectedProfile,
      sessionId: c.activeSessionId,
      explicitOnly: true,
    });
    fireEvent.keyDown(input(), { key: 'Tab' });
    expect(rewriteComposerPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        input: rawDraft,
        sessionId: c.activeSessionId,
        workspaceName: 'Oria',
        gitBranch: 'feature/review',
        botRole: 'Researcher',
        recentTurns: [
          { role: 'user', summary: 'Start the review' },
          { role: 'assistant', summary: 'Ready to investigate' },
        ],
        attachments: ['trace.png'],
      })
    );
    await screen.findByText('Review the attached trace.');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input().value).toBe('Review the attached trace.');
    expect(c.sendPrompt).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: 'z', ctrlKey: true });
    expect(input().value).toBe(rawDraft);
  });

  it('opens the Plus picker and sends picked attachments without requiring text', async () => {
    const c = controller(`picker-${++sequence}`);
    render(<BotConversationPane language="en" controller={c} />);
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start hands-free voice' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start dictation' })).toBeTruthy();
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const open = vi.spyOn(picker, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
    expect(open).toHaveBeenCalledOnce();
    fireEvent.change(picker, {
      target: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] },
    });
    await screen.findByText('notes.txt');
    expect(screen.queryByRole('button', { name: 'Start voice chat' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(c.sendPrompt).toHaveBeenCalledWith('', [
        expect.objectContaining({ name: 'notes.txt' }),
      ])
    );
    await waitFor(() => expect(screen.queryByText('notes.txt')).toBeNull());
  });

  it('appends microphone dictation to the current draft without submitting it', async () => {
    const c = controller(`dictation-${++sequence}`);
    Object.assign(window.electronAPI, {
      voiceInput: { start: vi.fn(async () => ({ ok: true, transcript: '  More   words  ' })) },
    });
    render(<BotConversationPane language="en" controller={c} />);
    fireEvent.change(input(), { target: { value: 'Existing draft.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(input().value).toBe('Existing draft. More words'));
    expect(c.sendPrompt).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('shows Stop for an empty live composer and sends follow-ups into the queue', async () => {
    const c = { ...controller(`stop-${++sequence}`), running: true };
    render(<BotConversationPane language="en" controller={c} />);
    const stop = screen.getByRole('button', { name: 'Stop' });
    expect(stop.parentElement?.lastElementChild).toBe(stop);
    fireEvent.click(stop);
    expect(c.stopTurn).toHaveBeenCalledOnce();
    fireEvent.change(input(), {
      target: { value: 'Run overnight and send me the result tomorrow' },
    });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    await waitFor(() => expect(input().value).toBe(''));
    expect(screen.getByText('Run overnight and send me the result tomorrow')).toBeTruthy();
    expect(c.sendPrompt).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('does not submit when Enter is used to confirm IME composition', () => {
    const c = controller(`ime-${++sequence}`);
    render(<BotConversationPane language="en" controller={c} />);
    fireEvent.change(input(), { target: { value: '中文' } });
    fireEvent.compositionStart(input());
    fireEvent.keyDown(input(), { key: 'Enter', keyCode: 229 });
    expect(c.sendPrompt).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input());
  });
});

describe('Bot composer pending boundaries', () => {
  it('shows a disabled Send while a folder attachment is still being imported', async () => {
    const c = controller(`folder-${++sequence}`);
    render(<BotConversationPane language="en" controller={c} />);
    let finish!: (entries: FileSystemEntry[]) => void;
    fireEvent.drop(input(), {
      dataTransfer: {
        files: [],
        items: [
          {
            kind: 'file',
            getAsFile: () => null,
            webkitGetAsEntry: () => ({
              name: 'folder',
              isDirectory: true,
              createReader: () => ({
                readEntries: (done: typeof finish) => {
                  finish = done;
                },
              }),
            }),
          },
        ],
      },
    });
    expect(screen.queryByRole('button', { name: 'Start voice chat' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    await act(async () => finish([]));
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false);
  });

  it('blocks new dictation when only the thread reports a running response', async () => {
    const c = controller(`thread-running-${++sequence}`);
    c.thread = { ...c.thread, running: true };
    const start = vi.fn(async () => ({ ok: true, transcript: 'Do not start' }));
    Object.assign(window.electronAPI, { voiceInput: { start } });
    render(<BotConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'This Bot is replying. Wait for its reply before starting dictation.'
    );
    expect(start).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });
});

it('discards files chosen after their picker conversation has changed', async () => {
  const alpha = controller(`picker-alpha-${++sequence}`);
  const beta = controller(`picker-beta-${sequence}`);
  const view = render(<BotConversationPane language="en" controller={alpha} />);
  fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
  view.rerender(<BotConversationPane language="en" controller={beta} />);
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    fireEvent.change(picker, { target: { files: [new File(['private'], 'previous-bot.txt')] } });
  });
  expect(screen.queryByText('previous-bot.txt')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Start hands-free voice' })).toBeTruthy();
  expect(alpha.sendPrompt).not.toHaveBeenCalled();
  expect(beta.sendPrompt).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
  await act(async () => {
    fireEvent.change(picker, { target: { files: [new File(['current'], 'current-bot.txt')] } });
  });
  expect(await screen.findByText('current-bot.txt')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(beta.sendPrompt).toHaveBeenCalledWith('', [
      expect.objectContaining({ name: 'current-bot.txt' }),
    ])
  );
  expect(alpha.sendPrompt).not.toHaveBeenCalled();
});
