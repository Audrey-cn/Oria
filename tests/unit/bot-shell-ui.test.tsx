import { StrictMode } from 'react';
import { readFileSync } from 'node:fs';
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
import { useBotShell } from '../../src/modules/bot-shell';
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import {
  BotForwardToast,
  BotMaterialHandoff,
  materialHandoffCandidates,
  type BotMaterialDeliveryOutcome,
  type BotMaterialSource,
  type BotMaterialTarget,
} from '../../src/modules/bot-shell/components/BotMaterialHandoff';
import type { BotOriaCoreApi, BotSession } from '../../src/modules/bot-shell/model/types';
import { useBotVoiceChat } from '../../src/modules/bot-shell/hooks/useBotVoiceChat';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import {
  getBotAppearance,
  saveBotAppearance,
} from '../../src/modules/bot-shell/model/botAppearance';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import { readBotPanelState } from '../../src/modules/bot-shell/model/botPanelState';
import { botComposerDrafts } from '../../src/modules/bot-shell/components/BotConversationPane';
import { processTracePrefKey } from '../../src/modules/bot-shell/hooks/botComposerStores';
import { formatRelativeTime } from '../../src/shared/utils/helpers';
import { installFocusModalityTracker } from '../../src/shared/lib/focusModality';
import { useAppStore } from '../../src/stores/useAppStore';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';

it('uses keyboard focus rings only after navigation keys and resets them on window focus', () => {
  const { dataset } = document.documentElement;
  const previous = dataset.focusModality;
  const stop = installFocusModalityTracker();
  const { getByRole } = render(<button type="button">Search</button>);
  const search = getByRole('button', { name: 'Search' });

  try {
    expect(dataset.focusModality).toBe('pointer');
    search.focus();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(dataset.focusModality).toBe('pointer');

    for (const [key, pointerEvent] of [
      ['Tab', fireEvent.pointerDown],
      ['ArrowDown', fireEvent.mouseDown],
      ['Home', fireEvent.touchStart],
    ] as const) {
      fireEvent.keyDown(search, { key });
      expect(dataset.focusModality).toBe('keyboard');
      pointerEvent(search);
      expect(dataset.focusModality).toBe('pointer');
    }
    fireEvent.keyDown(search, { key: 'PageDown' });
    expect(dataset.focusModality).toBe('keyboard');
    fireEvent(window, new FocusEvent('focus'));
    expect(dataset.focusModality).toBe('pointer');
    expect(document.activeElement).toBe(search);
  } finally {
    stop();
    if (previous === undefined) delete dataset.focusModality;
    else dataset.focusModality = previous;
  }
});

const themeTokens = readFileSync('src/styles/obsidian-tokens.css', 'utf8');
const botShellStyles = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');
// Inspect authored token references separately from the cascaded values on mounted elements.
function botShellRule(element: Element, selector: string): CSSStyleDeclaration {
  expect(element.matches(selector), selector).toBe(true);
  const style = Array.from(document.querySelectorAll('style')).find(
    (entry) => entry.textContent === botShellStyles
  );
  expect(style?.sheet).toBeTruthy();
  const rule = Array.from(style!.sheet!.cssRules).find(
    (entry) => (entry as CSSStyleRule).selectorText?.replace(/\s+/g, ' ') === selector
  ) as CSSStyleRule | undefined;
  expect(rule, selector).toBeTruthy();
  return rule!.style;
}

type Event = Parameters<ElectronAPI['oriaCore']['onEvent']>[0] extends (event: infer E) => void
  ? E
  : never;
let listeners: Set<(event: Event) => void>;
let api: BotOriaCoreApi;
const profile = (name: string, id: string | null = name) => ({
  name,
  profile: id,
  isDefault: id === null,
  path: '',
  gatewayRunning: false,
  model: null,
  provider: null,
  skillCount: 0,
  description: '',
  descriptionAuto: false,
});
const session = (id: string, p: string | null): BotSession => ({
  sessionId: id,
  storedSessionId: id,
  profile: p,
  title: id,
  updatedAt: id === 'a' ? '2026-02-01' : '2026-01-01',
  parentSessionId: null,
  pinned: false,
  source: 'desktop',
  archived: false,
  semanticArchive: null,
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
});
const profileSettings = (
  name: string
): Awaited<ReturnType<ElectronAPI['oriaCore']['describeProfile']>> => ({
  name,
  description: `${name} preferences`,
  soul: `# ${name} soul`,
  model: { provider: 'local', default: '' },
  skills: [],
  toolsets: [],
  toolsetsPinned: false,
  mcpServers: [],
});
const ledgerTask = (overrides: Partial<BotTaskRecord> = {}): BotTaskRecord => ({
  id: 'alpha-task',
  botId: 'alpha',
  title: 'Alpha background task',
  prompt: 'Keep working',
  tier: 'overnight',
  backend: 'oriaCore',
  status: 'running',
  budget: { maxDurationMs: 60000, maxRetries: 1, checkpointIntervalMs: 10000 },
  createdAt: 1,
  updatedAt: 1,
  retryCount: 0,
  approvals: [],
  tokenUsage: { input: 0, output: 0, total: 0 },
  eventSeq: 0,
  ...overrides,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function emit(type: string, id: string, payload: unknown) {
  act(() =>
    listeners.forEach((fn) =>
      fn({ type, session_id: id, payload, receivedAt: Date.now(), ownerId: 1 })
    )
  );
}
async function mount() {
  render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
  await screen.findByRole('button', { name: /Select Bot Alpha/ });
  await waitFor(() => expect(screen.queryByText('Loading conversation…')).toBeNull());
}
function openBotSettings(language: 'en' | 'zh' = 'en') {
  const settingsLabel = language === 'zh' ? '设置' : 'Settings';
  if (!screen.queryByRole('tab', { name: settingsLabel })) {
    fireEvent.click(
      screen.getByRole('button', { name: language === 'zh' ? 'Bot 动态' : 'Bot activity' })
    );
  }
  fireEvent.click(screen.getByRole('tab', { name: settingsLabel }));
}
function timeline() {
  return within(screen.getByRole('log'));
}
function choose(name: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`Select Bot ${name}`) }));
}
function send(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

function fileTransfer(
  files: File[],
  items: Array<{
    kind: string;
    getAsFile: () => File | null;
    webkitGetAsEntry?: () => unknown;
  }> = files.map((file) => ({
    kind: 'file',
    getAsFile: () => file,
    webkitGetAsEntry: () => null,
  }))
) {
  return { files, items, types: ['Files'] };
}

function localFile(name: string, path: string, type = 'application/octet-stream') {
  const file = new File(['contents'], name, { type });
  Object.defineProperty(file, 'path', { value: path });
  return file;
}

function installVoiceInput() {
  const recognition = deferred<{ ok: boolean; transcript?: string; error?: string }>();
  const previews = new Set<(update: { requestId: string; text: string }) => void>();
  const voice = {
    start: vi.fn(() => recognition.promise),
    startWithPreview: vi.fn((_requestId: string) => recognition.promise),
    onPreview: vi.fn((callback: (update: { requestId: string; text: string }) => void) => {
      previews.add(callback);
      return () => previews.delete(callback);
    }),
    stop: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    isAvailable: vi.fn(async () => true),
    transcribe: vi.fn(async () => ({ ok: false })),
    testEndpoint: vi.fn(async () => ({ ok: false })),
  };
  Object.assign(window.electronAPI, { voiceInput: voice });
  return { voice, recognition, previews };
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.removeItem('new-cc-bot-panels:v1');
  localStorage.removeItem('oria:bot-draft-receipts:v1');
  botComposerDrafts.clear();
  useAppStore.setState((state) => ({
    settings: { ...state.settings, voiceDictationEnabled: true, voiceTranscriptionEndpoint: '' },
  }));
  listeners = new Set();
  api = {
    listProfiles: vi.fn(async () => ['alpha', 'beta']),
    getProfileCatalog: vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Alpha', 'alpha'), profile('Beta', 'beta')],
    })),
    listSessions: vi.fn(async () => [session('a', 'alpha'), session('b', 'beta')]),
    activateSession: vi.fn(async () => {}),
    getHistory: vi.fn(async (id) => [
      { role: 'assistant' as const, content: `History ${id}`, rowId: 1 },
    ]),
    createSession: vi.fn(async (input) => ({
      sessionId: 'created',
      storedSessionId: 'created',
      profile: input.profile ?? null,
      workspaceKind: 'projectless' as const,
      projectId: null,
      cwd: null,
    })),
    submitPrompt: vi.fn(async () => ({ accepted: true as const })),
    interrupt: vi.fn(async () => ({ accepted: true as const, status: 'interrupted' as const })),
    createProfile: vi.fn(async () => profile('Gamma', 'gamma')),
    onEvent: vi.fn((fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    }),
  };
  // A healthy gateway keeps the header dot quiet by default.
  Object.assign(api, {
    getStatus: vi.fn(async () => ({ state: 'ready', version: '', commit: '' })),
    onStatus: vi.fn(() => () => {}),
  });
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { oriaCore: api } });
});
afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  if (getBotAppearance(null).displayName === '首席伙伴')
    saveBotAppearance(null, { displayName: undefined });
  if (getBotAppearance('alpha').displayName === '研发助手')
    saveBotAppearance('alpha', { displayName: undefined });
  vi.restoreAllMocks();
});

describe('standalone Bot Shell', () => {
  it('stops the selected conversation from its collapsed-drawer browser PiP', async () => {
    let activity!: (value: object) => void;
    Object.assign(window.electronAPI, {
      browser: {
        onAgentActivity: (cb: typeof activity) => {
          activity = cb;
          return () => {};
        },
        captureScreenshot: vi.fn(async () => ({
          ok: true,
          url: 'https://example.test/',
          imageDataUrl: 'data:image/jpeg;base64,YQ==',
        })),
      },
    });
    await mount();
    send('Inspect my page');
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalled());
    act(() =>
      activity({
        phase: 'running',
        tool: 'browser_click',
        controlOwner: 'agent',
        url: 'https://example.test/',
      })
    );
    const widget = (await screen.findByRole('img', { name: 'Preview' })).closest('[data-pip-z]')!;
    fireEvent.mouseEnter(widget);
    fireEvent.click(within(widget as HTMLElement).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(api.interrupt).toHaveBeenCalledWith('a'));
    await waitFor(() => expect(document.querySelector('[data-pip-z]')).toBeNull());
  });

  it('coalesces duplicate Chief aliases into one catalog card without hiding named Bots', async () => {
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [
        profile('Chief', null),
        profile('Legacy Chief', 'default'),
        profile('Empty Chief', ''),
        profile('Alpha', 'alpha'),
      ],
    }));
    api.listSessions = vi.fn(async () => [
      { ...session('chief-live', 'default'), title: 'Bot Chat' },
    ]);
    const { result } = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.allCards.map((card) => card.displayName)).toEqual(['Chief', 'Alpha']);
    expect(result.current.allCards.filter((card) => card.profile === null)).toHaveLength(1);
    expect(result.current.activeSessionId).toBe('chief-live');
  });

  it('keeps a newly created Chief session linked when the receipt uses a default alias', async () => {
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Chief', null)],
    }));
    api.listSessions = vi.fn(async () => []);
    api.createSession = vi.fn(async () => ({
      ...session('chief-created', 'default'),
      title: 'Bot Chat',
    }));
    const { result } = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(result.current.selectedBot?.displayName).toBe('Chief'));
    await act(async () => {
      expect(await result.current.sendPrompt('Hello Chief')).toBe(true);
    });
    expect(result.current.activeSessionId).toBe('chief-created');
    expect(result.current.selectedBot?.linkedSessionCount).toBe(1);
    expect(result.current.selectedBot?.profile).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it.each([
    [null, 'default'],
    [null, 'Default'],
    [null, ''],
    ['default', null],
    ['Default', null],
    ['', null],
  ] as const)(
    'links Chief history and archives with %j catalog and %j history profile aliases',
    async (catalogProfile, sessionProfile) => {
      api.getProfileCatalog = vi.fn(async () => ({
        activeProfile: null,
        profiles: [profile('Chief', catalogProfile)],
      }));
      api.listSessions = vi.fn(async () => [
        { ...session('chief-live', sessionProfile), title: 'Bot Chat' },
        { ...session('chief-archive', sessionProfile), archived: true },
      ]);
      const { result } = renderHook(() => useBotShell('en'));
      await waitFor(() => expect(result.current.selectedBot?.displayName).toBe('Chief'));
      expect(result.current.activeSessionId).toBe('chief-live');
      expect(result.current.selectedBot?.linkedSessionCount).toBe(1);
      expect(result.current.archives.map((entry) => entry.sessionId)).toEqual(['chief-archive']);
      await waitFor(() => expect(result.current.thread.loaded).toBe(true));
      await act(async () => {
        await result.current.sendPrompt('Continue Chief');
      });
      expect(api.createSession).not.toHaveBeenCalled();
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'chief-live',
        text: expect.stringContaining('Continue Chief'),
      });
    }
  );

  it('skips the permission lookup for a loaded, empty Bot thread', async () => {
    const history = deferred<Awaited<ReturnType<BotOriaCoreApi['getHistory']>>>();
    api.getHistory = vi.fn(() => history.promise);
    const getPermissionMode = vi.fn(async () => ({
      currentModeId: 'dont_ask',
      availableModes: [],
    }));
    Object.assign(api, { getPermissionMode });
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await waitFor(() => expect(api.getHistory).toHaveBeenCalled());
    await act(async () => history.resolve([]));
    expect(screen.queryByText('Loading conversation…')).toBeNull();
    expect(getPermissionMode).not.toHaveBeenCalled();
    expect(screen.queryByText('Full access is on')).toBeNull();
  });

  it.each(['trusted', 'full-auto'] as const)(
    'reads inherited %s access after Bot history loads without triggering a toggle warning',
    async (executionPolicy) => {
      const history = deferred<Awaited<ReturnType<BotOriaCoreApi['getHistory']>>>();
      const mode = deferred<Awaited<ReturnType<ElectronAPI['oriaCore']['getPermissionMode']>>>();
      api.getHistory = vi.fn(() => history.promise);
      const getPermissionMode = vi.fn(() => mode.promise);
      Object.assign(api, { getPermissionMode });
      const key = 'oria:full-access-warning-dismissed-until:v1';
      localStorage.removeItem(key);
      render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
      await waitFor(() => expect(api.getHistory).toHaveBeenCalled());
      expect(screen.queryByText('Full access is on')).toBeNull();
      expect(getPermissionMode).not.toHaveBeenCalled();

      await act(async () =>
        history.resolve([{ role: 'assistant', content: 'History a', rowId: 1 }])
      );
      expect(timeline().getByText('History a')).toBeTruthy();
      expect(getPermissionMode).toHaveBeenCalledWith({ sessionId: 'a' });
      await act(async () =>
        mode.resolve({ currentModeId: 'dont_ask', executionPolicy, availableModes: [] })
      );
      expect(screen.queryByText('Full access is on')).toBeNull();
      expect(localStorage.getItem(key)).toBeNull();
      expect(sessionStorage.getItem('oria:full-access-warning-dismissed-session:v1')).toBeNull();
    }
  );

  it('answers nested structured clarify batches directly with their qid contract', async () => {
    const respond = vi.fn(async () => {});
    Object.assign(api, { respond });
    await mount();
    emit('clarify.request', 'a', {
      request_id: 'nested-stream-batch',
      questions: [
        { qid: 'environment', question: 'Which environment?', choices: ['Staging', 'Production'] },
        { qid: 'regions', question: 'Which regions?', choices: ['EU', 'US'], multi_select: true },
      ],
    });
    const card = within(screen.getByRole('region', { name: 'Clarification needed' }));
    expect(card.queryByRole('button', { name: 'Respond in Workbench' })).toBeNull();
    fireEvent.click(card.getByRole('radio', { name: /Staging/ }));
    fireEvent.click(card.getByRole('checkbox', { name: /EU/ }));
    fireEvent.click(card.getByRole('checkbox', { name: /US/ }));
    fireEvent.click(card.getByRole('button', { name: 'Confirm answer' }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith({
        kind: 'clarify',
        sessionId: 'a',
        requestId: 'nested-stream-batch',
        answer: JSON.stringify({ answers: { environment: 'Staging', regions: '["EU","US"]' } }),
      })
    );
  });

  it('keeps answered legacy choices settled across later controller updates and remounts', async () => {
    Object.assign(api, { respond: vi.fn(async () => {}) });
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await waitFor(() => expect(timeline().getByText('History a')).toBeTruthy());
    emit('clarify.request', 'a', {
      request_id: 'legacy-stream-answer',
      question: 'Which environment?',
      choices: ['Staging', 'Production'],
    });
    const card = within(screen.getByRole('region', { name: 'Clarification needed' }));
    fireEvent.click(card.getByRole('radio', { name: /Staging/ }));
    fireEvent.click(card.getByRole('button', { name: 'Confirm answer' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Clarification needed' })).toBeNull()
    );
    emit('tool.start', 'a', {
      tool_id: 'legacy-next-tool',
      name: 'message_agent',
      args: { target: 'reviewer', message: 'Continue' },
    });
    expect(screen.queryByRole('region', { name: 'Clarification needed' })).toBeNull();
    view.unmount();
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await waitFor(() => expect(timeline().getByText('History a')).toBeTruthy());
    expect(screen.queryByRole('region', { name: 'Clarification needed' })).toBeNull();
  });

  it.each(['en', 'zh'] as const)(
    'shows all interactive prompt kinds and routes the %s response to the owning session',
    async (language) => {
      const inspect = vi.fn();
      const switchMode = vi.fn();
      render(
        <BotShell
          language={language}
          onSwitchToWorkbench={switchMode}
          onInspectInWorkbench={inspect}
        />
      );
      await waitFor(() => expect(timeline().getByText('History a')).toBeTruthy());
      const cases = [
        {
          kind: 'clarify',
          title: language === 'zh' ? '需要补充信息' : 'Clarification needed',
          payload: { questions: [{ question: 'Which environment?' }, 'Which region?'] },
          description: 'Which environment?',
        },
        {
          kind: 'sudo',
          title: language === 'zh' ? '需要 sudo 授权' : 'Sudo access needed',
          payload: { command: 'sudo install example' },
          description: 'sudo install example',
        },
        {
          kind: 'secret',
          title: language === 'zh' ? '需要密钥' : 'Secret needed',
          payload: { prompt: 'Provide the deployment key', env_var: 'DEPLOY_KEY' },
          description: 'Provide the deployment key',
        },
      ];
      for (const { kind, title, payload, description } of cases) {
        emit(`${kind}.request`, 'a', { request_id: `${kind}-1`, ...payload });
        const card = screen.getByRole('region', { name: title });
        expect(within(card).getByText(new RegExp(description))).toBeTruthy();
        if (kind === 'clarify') expect(card.textContent).toContain('Which region?');
        if (kind === 'secret') expect(within(card).getByText('DEPLOY_KEY')).toBeTruthy();
        expect(
          document
            .querySelector('.bot-header [data-motion-state]')
            ?.getAttribute('data-motion-state')
        ).toBe('awaiting-approval');
        fireEvent.click(
          within(card).getByRole('button', {
            name: language === 'zh' ? '前往工作台答复' : 'Respond in Workbench',
          })
        );
        expect(inspect).toHaveBeenLastCalledWith('a');
        expect(switchMode).not.toHaveBeenCalled();
        emit(`${kind}.expire`, 'a', { request_id: 'unrelated-request' });
        expect(screen.getByRole('region', { name: title })).toBe(card);
        emit(`${kind}.expire`, 'a', { request_id: `${kind}-1` });
        expect(screen.queryByRole('region', { name: title })).toBeNull();
      }
    }
  );

  it('keeps background prompts isolated and restores them after a Bots surface remount', async () => {
    const switchMode = vi.fn();
    const view = render(<BotShell language="en" onSwitchToWorkbench={switchMode} />);
    await waitFor(() => expect(timeline().getByText('History a')).toBeTruthy());
    emit('clarify.request', 'b', { request_id: 'beta-question', question: 'Confirm Beta scope?' });
    expect(screen.queryByRole('region', { name: 'Clarification needed' })).toBeNull();
    choose('Beta');
    const card = await screen.findByRole('region', { name: 'Clarification needed' });
    expect(within(card).getByText('Confirm Beta scope?')).toBeTruthy();
    expect(card.isConnected).toBe(true);
    fireEvent.click(within(card).getByRole('button', { name: 'Respond in Workbench' }));
    expect(switchMode).toHaveBeenCalledExactlyOnceWith('b');
    view.unmount();
    render(<BotShell language="en" onSwitchToWorkbench={switchMode} />);
    expect(await screen.findByRole('log', { name: 'Beta' })).toBeTruthy();
    expect(await screen.findByText('Confirm Beta scope?')).toBeTruthy();
    emit('host.prompt.withdrawn', 'b', { request_id: 'beta-question' });
    expect(screen.queryByRole('region', { name: 'Clarification needed' })).toBeNull();
  });

  it('preserves the focused clarification answer while the selected Bot hydrates its history', async () => {
    const betaHistory = deferred<Awaited<ReturnType<BotOriaCoreApi['getHistory']>>>();
    api.getHistory = vi.fn(async (id) =>
      id === 'b' ? betaHistory.promise : [{ role: 'assistant' as const, content: 'History a' }]
    );
    const respond = vi.fn(async () => {});
    Object.assign(api, { respond });
    await mount();
    emit('clarify.request', 'b', { request_id: 'beta-draft', question: 'Which branch?' });
    choose('Beta');
    const card = within(await screen.findByRole('region', { name: 'Clarification needed' }));
    const answer = card.getByRole('textbox', { name: 'Your answer' });
    answer.focus();
    fireEvent.change(answer, { target: { value: 'release' } });
    await act(async () => betaHistory.resolve([{ role: 'assistant', content: 'History b' }]));
    expect(timeline().getByText('History b')).toBeTruthy();
    expect(document.activeElement).toBe(answer);
    expect(answer).toHaveProperty('value', 'release');
    fireEvent.click(card.getByRole('button', { name: 'Confirm answer' }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledExactlyOnceWith({
        kind: 'clarify',
        requestId: 'beta-draft',
        sessionId: 'b',
        answer: 'release',
      })
    );
  });

  it('restores an explicitly opened execution record only in its owning Bot conversation', async () => {
    localStorage.setItem(processTracePrefKey, '1');
    try {
      api.getHistory = vi.fn(async (id) => [
        {
          role: 'assistant' as const,
          rowId: 1,
          turnId: 'turn-1',
          content: `Answer ${id}`,
          reasoning: `Reasoning ${id}`,
        },
      ]);
      await mount();
      fireEvent.click(timeline().getByRole('button', { name: 'Thought' }));
      expect(timeline().getByText('Reasoning a')).toBeTruthy();
      choose('Beta');
      await timeline().findByText('Answer b');
      expect(
        timeline().getByRole('button', { name: 'Thought' }).getAttribute('aria-expanded')
      ).toBe('false');
      choose('Alpha');
      await timeline().findByText('Answer a');
      expect(timeline().getByText('Reasoning a')).toBeTruthy();
    } finally {
      localStorage.removeItem(processTracePrefKey);
    }
  });

  it.each(['en', 'zh'] as const)(
    'wires conversation inspection, Bot settings and global settings in the %s Shell',
    async (language) => {
      const inspect = vi.fn();
      const openSettings = vi.fn();
      render(
        <BotShell
          language={language}
          onSwitchToWorkbench={vi.fn()}
          onInspectInWorkbench={inspect}
          onOpenSettings={openSettings}
        />
      );
      await waitFor(() => expect(timeline().getByText('History a')).toBeTruthy());
      const identity = screen.getByRole('button', {
        name: language === 'zh' ? 'Bot 动态' : 'Bot activity',
      });
      expect(identity.getAttribute('title')).toBeNull();
      fireEvent.click(identity);
      expect(
        screen.getByRole('tab', {
          name: language === 'zh' ? '动态' : 'Activity',
          selected: true,
        })
      ).toBeTruthy();
      openBotSettings(language);
      const drawer = screen.getByRole('complementary', {
        name: language === 'zh' ? '智能体设置' : 'Bot settings',
      });
      fireEvent.click(
        screen.getByRole('button', {
          name: language === 'zh' ? '在工作台检视' : 'Inspect in Workbench',
        })
      );
      expect(inspect).toHaveBeenCalledExactlyOnceWith('a');
      expect(within(drawer).getAllByRole('tab')).toHaveLength(2);
      expect(
        within(drawer).getByRole('textbox', {
          name: language === 'zh' ? '名称' : 'Name',
        })
      ).toHaveProperty('value', '');
      fireEvent.click(
        screen.getByRole('button', {
          name: language === 'zh' ? 'User · 设置 · ⌘,' : 'User · Settings · ⌘,',
        })
      );
      expect(openSettings).toHaveBeenCalledOnce();
    }
  );

  it.each([true, false])(
    'does not declare a running reply failed on a recoverable disconnect (host event first %s)',
    async (hostFirst) => {
      const subscribers = new Set<(s: { state: string; failure?: { code: string } }) => void>();
      Object.assign(api, {
        onStatus: (cb: (s: { state: string }) => void) => {
          subscribers.add(cb);
          return () => subscribers.delete(cb);
        },
      });
      const dropped = () =>
        act(() =>
          subscribers.forEach((cb) =>
            cb({ state: 'restarting', failure: { code: 'ORIA_CORE_TRANSPORT_CLOSED' } })
          )
        );
      const exit = () => emit('host.runtime-exit', 'a', { status: 'reconnecting' });
      await mount();
      choose('Alpha');
      await screen.findByText('History a');
      send('One request');
      await waitFor(() => expect(api.submitPrompt).toHaveBeenCalledOnce());
      emit('message.delta', 'a', { text: 'Part of the answer' });
      if (hostFirst) exit();
      else dropped();
      expect(timeline().queryByRole('alert')).toBeNull();
      if (hostFirst) dropped();
      else exit();
      expect(timeline().queryByRole('alert')).toBeNull();
      expect(timeline().getByText('Part of the answer')).toBeTruthy();
      if (hostFirst) {
        emit('message.delta', 'a', { text: 'Part of the answer restored', recovered_prefix: true });
        await waitFor(() =>
          expect(timeline().getByText('Part of the answer restored')).toBeTruthy()
        );
        expect(timeline().queryByRole('alert')).toBeNull();
      } else {
        act(() => subscribers.forEach((cb) => cb({ state: 'crashed' })));
        expect(timeline().getByRole('alert')).toBeTruthy();
      }
      expect(api.submitPrompt).toHaveBeenCalledOnce();
    }
  );

  it.each([true, false])(
    'waits for durable history before deciding an idle reattached turn was interrupted (completed %s)',
    async (completed) => {
      const subscribers = new Set<(s: { state: string; failure?: { code: string } }) => void>();
      Object.assign(api, {
        onStatus: (cb: (s: { state: string }) => void) => {
          subscribers.add(cb);
          return () => subscribers.delete(cb);
        },
      });
      await mount();
      choose('Alpha');
      await screen.findByText('History a');
      send('One request');
      await waitFor(() => expect(api.submitPrompt).toHaveBeenCalledOnce());
      emit('message.delta', 'a', { text: 'Part of the answer' });
      act(() =>
        subscribers.forEach((cb) =>
          cb({ state: 'restarting', failure: { code: 'ORIA_CORE_TRANSPORT_CLOSED' } })
        )
      );
      const history = Promise.withResolvers<Awaited<ReturnType<typeof api.getHistory>>>();
      Object.assign(api, { activateSession: vi.fn(async () => ({ running: false })) });
      vi.mocked(api.getHistory)
        .mockClear()
        .mockImplementationOnce(() => history.promise);
      act(() => subscribers.forEach((cb) => cb({ state: 'ready' })));
      await waitFor(() => expect(api.getHistory).toHaveBeenCalledWith('a'));
      expect(timeline().queryByRole('alert')).toBeNull();
      await act(async () =>
        history.resolve([
          { role: 'assistant', content: 'History a', rowId: 1 },
          { role: 'user', content: 'One request', rowId: 2 },
          ...(completed
            ? [{ role: 'assistant' as const, content: 'Part of the answer restored', rowId: 3 }]
            : []),
        ])
      );
      if (completed) {
        expect(timeline().getByText('Part of the answer restored')).toBeTruthy();
        expect(timeline().queryByRole('alert')).toBeNull();
      } else {
        expect(timeline().getByText('Part of the answer')).toBeTruthy();
        expect(timeline().getByRole('alert')).toBeTruthy();
      }
      expect(api.submitPrompt).toHaveBeenCalledOnce();
    }
  );

  it('keeps a Bot reply pending across a failed attach probe before the replacement gateway is ready', async () => {
    const watchers = new Set<(s: { state: string; failure?: { code: string } }) => void>();
    Object.assign(api, {
      onStatus: (cb: (s: { state: string }) => void) => {
        watchers.add(cb);
        return () => watchers.delete(cb);
      },
    });
    await mount();
    choose('Alpha');
    await screen.findByText('History a');
    send('Write once');
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalledOnce());
    emit('message.delta', 'a', { text: 'Verified so far' });
    emit('host.runtime-exit', 'a', { status: 'reconnecting' });
    for (const code of ['ORIA_CORE_TRANSPORT_CLOSED', 'ORIA_CORE_PROCESS_EXIT']) {
      act(() => watchers.forEach((cb) => cb({ state: 'restarting', failure: { code } })));
      expect(timeline().queryByRole('alert')).toBeNull();
      expect(timeline().getByText('Verified so far')).toBeTruthy();
    }
    act(() => watchers.forEach((cb) => cb({ state: 'crashed' })));
    expect(timeline().getByRole('alert')).toBeTruthy();
    expect(api.submitPrompt).toHaveBeenCalledOnce();
  });

  it('waits for the Bot to reclaim its session before reading receipts after reconnect', async () => {
    const subscribers = new Set<(s: { state: string }) => void>();
    const getPermissionMode = vi.fn(async () => ({ executionPolicy: 'trusted' }));
    const listModelOptions = vi.fn(async () => ({ providers: [], profile: 'alpha' }));
    Object.assign(api, {
      getPermissionMode,
      listModelOptions,
      onStatus: (cb: (s: { state: string }) => void) => {
        subscribers.add(cb);
        return () => subscribers.delete(cb);
      },
      getPromptReceipt: vi.fn(async () => null),
      resolveUnknownPrompt: vi.fn(),
    });
    const emitStatus = (state: string) => act(() => subscribers.forEach((cb) => cb({ state })));
    await mount();
    choose('Alpha');
    await waitFor(() => expect(api.getPromptReceipt).toHaveBeenCalledWith({ sessionId: 'a' }));
    const claim = Promise.withResolvers<void>();
    vi.mocked(api.activateSession)
      .mockClear()
      .mockImplementationOnce(() => claim.promise);
    vi.mocked(api.getPromptReceipt!).mockClear();
    getPermissionMode.mockClear();
    listModelOptions.mockClear();
    emitStatus('restarting');
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Keep my private draft while reconnecting' },
    });
    emitStatus('ready');
    await waitFor(() => expect(api.activateSession).toHaveBeenCalledWith('a'));
    expect(api.getPromptReceipt).not.toHaveBeenCalled();
    expect(getPermissionMode).not.toHaveBeenCalled();
    expect(listModelOptions).not.toHaveBeenCalled();
    await act(async () => claim.resolve());
    expect(getPermissionMode).toHaveBeenCalledExactlyOnceWith({ sessionId: 'a' });
    await waitFor(() =>
      expect(api.getPromptReceipt).toHaveBeenCalledExactlyOnceWith({ sessionId: 'a' })
    );
  });

  it('shares gateway availability between the selected Bot header and sidebar', async () => {
    const statusListeners = new Set<
      (status: { state: string; version: string; commit: string }) => void
    >();
    Object.assign(api, {
      getStatus: vi.fn(async () => ({ state: 'ready', version: '', commit: '' })),
      onStatus: vi.fn(
        (listener: (status: { state: string; version: string; commit: string }) => void) => {
          statusListeners.add(listener);
          return () => {
            statusListeners.delete(listener);
          };
        }
      ),
    });
    await mount();
    const headerNode = document.querySelector<HTMLElement>('.bot-header')!;
    const header = within(headerNode);
    const orb = headerNode.querySelector('.bot-orb');
    await waitFor(() => expect(orb?.getAttribute('data-gateway-state')).toBe('ready'));
    expect(orb?.querySelector('.bot-orb-presence')).toBeNull();
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'Keep this draft' } });
    act(() =>
      statusListeners.forEach((receive) => receive({ state: 'stopped', version: '', commit: '' }))
    );
    expect(header.getByRole('status', { name: 'Offline' })).toBeTruthy();
    expect(header.queryByText('Offline')).toBeNull();
    expect(
      within(screen.getByRole('button', { name: 'Select Bot Alpha' })).getByRole('status', {
        name: 'Offline',
      })
    ).toBeTruthy();
    await act(async () =>
      statusListeners.forEach((receive) => receive({ state: 'ready', version: '', commit: '' }))
    );
    expect(input).toHaveProperty('value', 'Keep this draft');
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(orb?.getAttribute('data-gateway-state')).toBe('ready');
    expect(orb?.querySelector('.bot-orb-presence')).toBeNull();
    expect(header.queryByText('Online')).toBeNull();
  });

  it('uses the live draft model in the Chief transcript without opening Bot settings', async () => {
    const catalog = {
      profile: null,
      current: { provider: 'local', model: 'research' },
      sessionCurrent: null,
      deferred: null,
      refreshedAt: '2026-11-28',
      providers: [
        {
          slug: 'local',
          name: 'Local',
          source: 'local',
          configured: true,
          authenticated: true,
          available: true,
          current: true,
          userDefined: false,
          authKind: 'local',
          warning: null,
          models: ['balanced', 'research'].map((model) => ({
            provider: 'local',
            model,
            name: model,
            featured: false,
            supportsFast: false,
            supportsReasoning: false,
            contextWindow: null,
            inputPrice: null,
            outputPrice: null,
            warning: null,
          })),
        },
      ],
    };
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Chief', null), profile('Alpha', 'alpha')],
    }));
    api.listSessions = vi.fn(async () => [
      { ...session('chief', null), title: 'Bot Chat' },
      session('a', 'alpha'),
    ]);
    api.listModelOptions = vi.fn(async () => catalog);
    api.getHistory = vi.fn(async () => [
      {
        role: 'assistant' as const,
        rowId: 1,
        content:
          '```newcc-bot-draft\n{"displayName":"Gamma","model":"research","provider":"local"}\n```',
      },
    ]);
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('button', { name: 'Select Bot Alpha' });
    choose('Chief');
    const create = await timeline().findByRole('button', { name: 'Create Bot', exact: true });
    await waitFor(() => expect(create.matches(':disabled')).toBe(false));
    expect(api.listModelOptions).toHaveBeenCalledWith({ profile: null, sessionId: 'chief' });
    fireEvent.click(create);
    await screen.findByRole('button', { name: 'Open Chat' });
    expect(api.createProfile).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'local', model: 'research' })
    );
  });

  it('creates a finalized in-chat Bot draft without navigating until Open Chat', async () => {
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Chief', null), profile('Alpha', 'alpha')],
    }));
    api.listSessions = vi.fn(async () => [
      { ...session('chief', null), title: 'Bot Chat' },
      session('a', 'alpha'),
    ]);
    await mount();
    choose('Chief');
    await timeline().findByText('History chief');
    const text =
      'Ready to create.\n```newcc-bot-draft\n{"displayName":"Gamma","name":"gamma","description":"Research"}\n```';
    emit('message.delta', 'chief', { text });
    const streamingButton = timeline().getByRole('button', { name: 'Create Bot', exact: true });
    expect(streamingButton.matches(':disabled')).toBe(true);
    api.getHistory = vi.fn(async (id) => [
      { role: 'assistant' as const, content: `History ${id}`, rowId: 1 },
      ...(id === 'chief' ? [{ role: 'assistant' as const, content: text, rowId: 2 }] : []),
    ]);
    await act(async () => emit('message.complete', 'chief', { text }));
    fireEvent.click(timeline().getByRole('button', { name: 'Create Bot', exact: true }));
    await timeline().findByRole('button', { name: 'Open Chat' });
    expect(api.createProfile).toHaveBeenCalledOnce();
    expect(
      screen.getByRole('button', { name: 'Select Bot Chief' }).getAttribute('aria-current')
    ).toBe('true');
    fireEvent.click(timeline().getByRole('button', { name: 'Open Chat' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Select Bot Gamma' }).getAttribute('aria-current')
      ).toBe('true')
    );
    choose('Chief');
    expect(timeline().getByRole('button', { name: 'Open Chat' })).toBeTruthy();
    expect(timeline().queryByRole('button', { name: 'Create Bot', exact: true })).toBeNull();
  });

  it('claims a newly discovered session only when the selected Bot has no conversation yet', async () => {
    api.listSessions = vi.fn(async () => []);
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.activeSessionId).toBeNull();
    api.listSessions = vi.fn(async () => [session('external-a', 'alpha')]);
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(result.current.activeSessionId).toBe('external-a'));
    expect(api.activateSession).toHaveBeenCalledWith('external-a');
    await waitFor(() => expect(result.current.thread.messages[0]?.text).toBe('History external-a'));
  });
  it('keeps an initial load failure recoverable when an explicit profile change supersedes it', async () => {
    let notify!: () => void;
    Object.assign(window.electronAPI, {
      oriaCoreRuntime: {
        onProfilesChanged(listener: () => void) {
          notify = listener;
          return () => {};
        },
      },
    });
    const initial = deferred<string[]>();
    api.listProfiles = vi
      .fn()
      .mockReturnValueOnce(initial.promise)
      .mockRejectedValueOnce(new Error('Profile sync failed'));
    const { result } = renderHook(() => useBotShell());
    act(() => notify());
    await act(async () => initial.resolve(['alpha', 'beta']));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Profile sync failed');
    api.listProfiles = vi.fn(async () => ['alpha', 'beta']);
    await act(async () => result.current.refresh());
    expect(result.current.allCards.length).toBeGreaterThan(0);
    expect(result.current.error).toBeNull();
  });
  it.each(['succeeds', 'fails'])(
    'serializes profile creation when the first request %s',
    async (firstResult) => {
      const fails = firstResult === 'fails';
      const first = Promise.withResolvers<ReturnType<typeof profile>>();
      const second = deferred<ReturnType<typeof profile>>();
      const createProfile = vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      Object.assign(window.electronAPI, { oriaCoreRuntime: { createProfile } });
      const { result } = renderHook(() => useBotShell());
      await waitFor(() => expect(result.current.loading).toBe(false));
      const onFirstCreated = vi.fn();
      const onSecondCreated = vi.fn();
      let firstOutcome!: Promise<boolean | Error>;
      let secondOutcome!: Promise<boolean>;
      await act(async () => {
        firstOutcome = result.current
          .createBot('first', { select: false, throwOnError: true, onCreated: onFirstCreated })
          .catch((error: Error) => error);
        secondOutcome = result.current.createBot('second', {
          select: false,
          onCreated: onSecondCreated,
        });
      });
      expect(result.current.creating).toBe(true);
      expect(createProfile).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ name: 'first' })
      );

      await act(async () => {
        if (fails) first.reject(new Error('Profile service unavailable'));
        else first.resolve(profile('First', 'first'));
        const outcome = await firstOutcome;
        if (fails)
          expect(outcome).toEqual(new Error('Something went wrong. Try again or run diagnostics.'));
        else expect(outcome).toBe(true);
      });
      expect(createProfile).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: 'second' }));
      expect(result.current.creating).toBe(true);
      if (fails) expect(onFirstCreated).not.toHaveBeenCalled();
      else expect(onFirstCreated).toHaveBeenCalledExactlyOnceWith('first');

      await act(async () => {
        second.resolve(profile('Second', 'second'));
        expect(await secondOutcome).toBe(true);
      });
      expect(onSecondCreated).toHaveBeenCalledExactlyOnceWith('second');
      expect(result.current.creating).toBe(false);
    }
  );

  it('creates through Track 1 with full profile details and persists the Unicode identity', async () => {
    const createProfile = vi.fn(async () => profile('unicode-bot', 'unicode-bot'));
    Object.assign(window.electronAPI, { oriaCoreRuntime: { createProfile } });
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      expect(
        await result.current.createBot({
          name: 'unicode-bot',
          displayName: '研发 助手 🐾',
          description: 'Build safely',
          soul: 'Review changes',
          provider: 'local',
          model: 'coder',
          appearance: { persona: 'paper-book', paletteName: 'emerald-teal' },
        })
      ).toBe(true);
    });
    expect(createProfile).toHaveBeenCalledWith({
      name: 'unicode-bot',
      cloneSource: { kind: 'none' },
      description: 'Build safely',
      soul: 'Review changes',
      provider: 'local',
      model: 'coder',
    });
    expect(result.current.selectedBot?.displayName).toBe('研发 助手 🐾');
    expect(getBotAppearance('unicode-bot').persona).toBe('paper-book');
    expect(result.current.allCards.some((card) => card.profile === 'unicode-bot')).toBe(true);
    window.localStorage.removeItem('oria:bot-appearance:v1');
  });

  it('deletes the captured nondefault profile without resurrecting it from a stale catalog', async () => {
    const deleteProfile = vi.fn(async () => ({ deletedProfile: 'alpha' }));
    Object.assign(window.electronAPI, { oriaCoreRuntime: { deleteProfile } });
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const alpha = result.current.allCards.find((card) => card.profile === 'alpha')!;
    await act(async () => {
      expect(await result.current.deleteBot?.(alpha)).toBe(true);
    });
    expect(deleteProfile).toHaveBeenCalledWith({ profile: 'alpha' });
    expect(result.current.allCards.some((card) => card.profile === 'alpha')).toBe(false);
    expect(result.current.selectedProfile).toBe('beta');
  });
  it('silently syncs profile events and focus without replacing a conversation or draft', async () => {
    const changed = new Set<() => void>();
    const unsubscribe = vi.fn();
    const subscribe = vi.fn((listener: () => void) => {
      changed.add(listener);
      return () => {
        changed.delete(listener);
        unsubscribe();
      };
    });
    Object.assign(window.electronAPI, {
      oriaCoreRuntime: { onProfilesChanged: subscribe },
    });
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('button', { name: 'Select Bot Alpha' });
    await timeline().findByText('History a');
    const draft = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(draft, { target: { value: 'Keep this draft' } });
    const pending =
      deferred<Awaited<ReturnType<NonNullable<BotOriaCoreApi['getProfileCatalog']>>>>();
    api.getProfileCatalog = vi.fn(() => pending.promise);
    act(() => changed.forEach((listener) => listener()));
    expect(screen.getByRole('navigation', { name: 'Bots' }).getAttribute('aria-busy')).toBe(
      'false'
    );
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(draft);
    await act(async () =>
      pending.resolve({
        activeProfile: null,
        profiles: [
          profile('Alpha', 'alpha'),
          profile('Beta', 'beta'),
          profile('Chief-created', 'new-bot'),
        ],
      })
    );
    expect(await screen.findByRole('button', { name: 'Select Bot Chief-created' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Alpha' })).toBeTruthy();
    expect((draft as HTMLTextAreaElement).value).toBe('Keep this draft');
    expect(api.getHistory).toHaveBeenCalledTimes(1);
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Alpha', 'alpha'), profile('Focus-created', 'focus-bot')],
    }));
    fireEvent.focus(window);
    expect(await screen.findByRole('button', { name: 'Select Bot Focus-created' })).toBeTruthy();
    view.unmount();
    expect(changed.size).toBe(0);
    expect(unsubscribe).toHaveBeenCalledTimes(subscribe.mock.calls.length);
  });

  it('refreshes profiles after even an unscoped message.complete without attributing its text', async () => {
    await mount();
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Alpha', 'alpha'), profile('Turn-created', 'turn-bot')],
    }));
    emit('message.complete', '', { text: 'Unscoped reply' });
    expect(await screen.findByRole('button', { name: 'Select Bot Turn-created' })).toBeTruthy();
    expect(timeline().queryByText('Unscoped reply')).toBeNull();
    expect(timeline().getByText('History a')).toBeTruthy();
  });
  it('keeps aggregated delegation progress inside the assistant turn through polling and completion', async () => {
    await mount();
    send('Prepare the report');
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalled());
    emit('tool.complete', 'a', {
      tool_id: 'delegate',
      name: 'delegate_task',
      result: {
        status: 'dispatched',
        delegation_id: 'batch',
        goals: ['Draft', 'Review'],
        subagent_ids: ['one', 'two'],
      },
    });
    const pill = () =>
      screen.getByRole('log').querySelector('[data-interactive-card="task-recovery"]');
    expect(pill()?.closest('.bot-turn.bot-turn--assistant')).toBeTruthy();
    expect(pill()?.closest('article.bot-message--assistant')).toBeNull();
    expect(timeline().getByText('Collaborating · 0/2 done')).toBeTruthy();
    emit('message.delta', 'a', { text: 'Working on the report.' });
    expect(pill()?.closest('.bot-turn')?.querySelector('article')?.textContent).toContain(
      'Working on the report.'
    );
    emit('tool.start', 'a', { tool_id: 'poll', name: 'delegate_task', args: { action: 'list' } });
    emit('tool.complete', 'a', {
      tool_id: 'poll',
      name: 'delegate_task',
      result: JSON.stringify({
        action: 'list',
        subagents: [
          { subagent_id: 'one', status: 'completed', response: '**Draft ready**' },
          { subagent_id: 'two', status: 'running' },
        ],
      }),
    });
    expect(
      screen.getByRole('log').querySelectorAll('[data-interactive-card="task-recovery"]')
    ).toHaveLength(1);
    expect(timeline().getByText('Collaborating · 1/2 done')).toBeTruthy();
    expect(screen.getByRole('log').textContent).not.toContain('"subagents"');
    emit('subagent.complete', 'a', {
      subagent_id: 'two',
      delegation_id: 'batch',
      status: 'completed',
      summary: 'Review ready',
    });
    api.getHistory = vi.fn(async () => [
      { role: 'user' as const, content: 'Prepare the report', rowId: 2 },
      { role: 'assistant' as const, content: 'Report complete.', rowId: 3 },
    ]);
    emit('message.complete', 'a', { text: 'Report complete.' });
    // Settled delegations stay in the header Activity Popover instead of duplicating prose below the reply.
    expect(pill()).toBeNull();
    send('Next request');
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalledTimes(2));
    expect(pill()).toBeNull();
    expect(document.querySelector('[data-bot-live-status]')?.contains(pill() ?? null)).toBeFalsy();
  });
  it.each(['en', 'zh'] as const)(
    'keeps one live status on the timeline through intermediate text and multi-tool activity in %s',
    async (language) => {
      const matchMedia = window.matchMedia;
      vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
        ...matchMedia(query),
        matches: query === '(prefers-reduced-motion: reduce)',
      }));
      render(<style>{botShellStyles}</style>);
      render(<BotShell language={language} onSwitchToWorkbench={vi.fn()} />);
      const input = await screen.findByRole('textbox', {
        name: language === 'zh' ? '消息' : 'Message',
      });
      await waitFor(() => expect((input as HTMLTextAreaElement).disabled).toBe(false));
      const status = () => document.querySelector<HTMLElement>('.bot-live-turn');
      const expectStatus = (label: string) => {
        const row = status()!;
        expect(row?.getAttribute('role')).toBe('status');
        expect(row?.closest('.bot-timeline')).toBeTruthy();
        expect(row?.textContent).toContain(label);
        expect(row?.querySelector('time')?.getAttribute('aria-hidden')).toBe('true');
        expect(document.querySelectorAll('.bot-live-turn, [data-bot-live-status]')).toHaveLength(1);
      };
      const thinking = language === 'zh' ? '理一下思路…' : 'Thinking…';
      const writing = language === 'zh' ? '正在回复…' : 'Writing reply…';
      const search = language === 'zh' ? '正在查找工具…' : 'Find tools…';
      const skill = language === 'zh' ? '正在查看技能…' : 'View skill…';
      const writingFile = language === 'zh' ? '正在写入文件…' : 'Write file…';
      const completed = (count: number) =>
        language === 'zh' ? `已完成 ${count} 步` : `Completed ${count} steps`;
      const handoff = language === 'zh' ? '正在交接给 reviewer…' : 'Handing off to reviewer…';
      expect(status()).toBeNull();
      fireEvent.change(input, { target: { value: 'Hello' } });
      fireEvent.click(screen.getByRole('button', { name: language === 'zh' ? '发送' : 'Send' }));
      await waitFor(() => expect(api.submitPrompt).toHaveBeenCalled());
      expectStatus(thinking);
      emit('message.delta', 'b', { text: 'Other Bot' });
      expectStatus(thinking);
      emit('message.delta', 'a', { text: '**First token**' });
      expect(timeline().getByText('First token').tagName).toBe('STRONG');
      expectStatus(writing);
      emit('tool.start', 'a', { tool_id: 'search-1', name: 'tool_search' });
      expectStatus(search);
      emit('tool.start', 'a', { tool_id: 'skill-2', name: 'skill_view' });
      expectStatus(skill);
      emit('message.interim', 'a', { text: '**First token**' });
      expectStatus(skill);
      expect(timeline().getAllByText('First token')).toHaveLength(1);
      emit('tool.complete', 'a', { tool_id: 'search-1', name: 'tool_search', result: {} });
      expectStatus(skill);
      emit('tool.complete', 'a', { tool_id: 'skill-2', name: 'skill_view', result: {} });
      expectStatus(completed(2));
      emit('tool.start', 'a', {
        tool_id: 'team-3',
        name: 'delegate_task',
        args: { goal: 'Review', target: 'reviewer' },
      });
      expectStatus(handoff);
      emit('tool.complete', 'a', {
        tool_id: 'team-3',
        name: 'delegate_task',
        result: { status: 'dispatched', delegation_id: 'batch-3', subagent_ids: ['reviewer'] },
      });
      emit('tool.start', 'a', { tool_id: 'write-4', name: 'write_file' });
      expectStatus(handoff);
      emit('subagent.complete', 'a', {
        subagent_id: 'reviewer',
        delegation_id: 'batch-3',
        status: 'completed',
        summary: 'Reviewed',
      });
      expectStatus(writingFile);
      emit('tool.complete', 'a', { tool_id: 'write-4', name: 'write_file', result: {} });
      expectStatus(completed(4));
      emit('tool.start', 'a', {
        tool_id: 'team-5',
        name: 'message_agent',
        args: { target: 'reviewer' },
      });
      expectStatus(handoff);
      api.getHistory = vi.fn(async (id) => [
        { role: 'assistant' as const, content: `History ${id}`, rowId: 1 },
        ...(id === 'a' ? [{ role: 'assistant' as const, content: 'Finished', rowId: 2 }] : []),
      ]);
      emit('message.complete', 'a', { text: 'Finished' });
      expect(status()).toBeNull();
      expect(await timeline().findByText('Finished')).toBeTruthy();
    }
  );

  it('explains a rate-limited completion after the failed-turn history row arrives', async () => {
    await mount();
    send('Follow up');
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalledOnce());
    const notice =
      'Your request was not processed. Send it again if you still want me to carry it out.';
    api.getHistory = vi.fn(async () => [
      { role: 'user' as const, content: 'Follow up', rowId: 2 },
      { role: 'assistant' as const, content: notice, rowId: 3 },
    ]);
    emit('message.start', 'a', {});
    emit('message.complete', 'a', {
      status: 'error',
      failure_reason: 'rate_limit',
      error_surface: { layer: 'provider', code: 'rate_limit', retryable: true },
      text: 'private provider diagnostic',
    });
    await waitFor(() => expect(api.getHistory).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('log').textContent).toContain('switch models'));
    expect(screen.getByRole('log').textContent).not.toMatch(/run diagnostics|private provider/);
    expect(timeline().queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(api.submitPrompt).toHaveBeenCalledOnce();
  });

  it.each(['complete', 'interrupted', 'error', 'runtime-exit', 'rejected'])(
    'clears live status when a waiting turn ends with %s',
    async (ending) => {
      const submission = deferred<void>();
      if (ending === 'rejected')
        api.submitPrompt = vi.fn(async () => {
          await submission.promise;
          throw new Error('Rejected');
        });
      await mount();
      send('Wait for a reply');
      await waitFor(() => expect(document.querySelector('.bot-live-turn')).toBeTruthy());
      if (ending === 'rejected') {
        await act(async () => submission.resolve());
      } else if (ending === 'runtime-exit') {
        emit('host.runtime-exit', '', {});
      } else {
        emit('message.complete', 'a', { text: '', status: ending });
      }
      await waitFor(() => expect(document.querySelector('.bot-live-turn')).toBeNull());
    }
  );

  it('keeps waiting feedback scoped to the selected Bot and removes composer footer metadata', async () => {
    await mount();
    const form = screen.getByRole('textbox', { name: 'Message' }).closest('form')!;
    expect(form.querySelector('.bot-composer')?.nextElementSibling).toBeNull();
    expect(form.textContent).not.toContain('Enter to send');
    expect(form.querySelector('.bot-composer-meta')).toBeNull();
    send('Keep thinking');
    await waitFor(() => expect(document.querySelector('.bot-live-turn')).toBeTruthy());
    choose('Beta');
    await timeline().findByText('History b');
    expect(document.querySelector('.bot-live-turn')).toBeNull();
    choose('Alpha');
    expect(document.querySelector('.bot-live-turn')).toBeTruthy();
  });

  it.each(['en', 'zh'] as const)(
    'shows a file drop indicator across nested pane elements in %s',
    async (language) => {
      render(<BotShell language={language} onSwitchToWorkbench={vi.fn()} />);
      const input = await screen.findByRole('textbox', {
        name: language === 'zh' ? '消息' : 'Message',
      });
      await waitFor(() => expect((input as HTMLTextAreaElement).disabled).toBe(false));
      const pane = input.closest('main')!;
      const dataTransfer = fileTransfer([new File(['hi'], 'note.txt')]);
      const label =
        language === 'zh' ? '松开即可附加文件或文件夹' : 'Drop files or folders to attach';
      fireEvent.dragEnter(pane, { dataTransfer });
      expect(screen.getByText(label)).toBeTruthy();
      fireEvent.dragEnter(input, { dataTransfer });
      fireEvent.dragLeave(input, { dataTransfer });
      expect(screen.getByText(label)).toBeTruthy();
      expect(fireEvent.dragOver(input, { dataTransfer })).toBe(false);
      fireEvent.dragLeave(pane, { dataTransfer });
      expect(screen.queryByText(label)).toBeNull();
      fireEvent.dragEnter(input, { dataTransfer: { types: ['text/plain'], items: [], files: [] } });
      expect(screen.queryByText(label)).toBeNull();
      fireEvent.dragEnter(pane, { dataTransfer });
      fireEvent.dragEnd(window);
      expect(screen.queryByText(label)).toBeNull();
    }
  );

  it('attaches any local file once, removes chips, and sends an attachment-only prompt with its path', async () => {
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    const file = localFile('archive.bin', '/tmp/archive.bin');
    const dataTransfer = fileTransfer([file]);
    fireEvent.drop(input.closest('main')!, { dataTransfer });
    const remove = await screen.findByRole('button', { name: 'Remove attachment archive.bin' });
    expect(screen.getAllByRole('button', { name: 'Remove attachment archive.bin' })).toHaveLength(
      1
    );
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(
      false
    );
    fireEvent.click(remove);
    expect(screen.getByRole('button', { name: 'Start hands-free voice' })).toBeTruthy();
    fireEvent.drop(input, { dataTransfer });
    await screen.findByRole('button', { name: 'Remove attachment archive.bin' });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringContaining('/tmp/archive.bin'),
      })
    );
    const payload = vi.mocked(api.submitPrompt).mock.calls[0][0];
    expect(payload.text).toContain('archive.bin');
    expect(payload.text).toContain('application/octet-stream');
    expect(payload.text).toContain('8');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Remove attachment archive.bin' })).toBeNull()
    );
  });

  it('reads all shallow directory batches and keeps a folder chip without treating it as a file', async () => {
    await mount();
    const folder = localFile('my-folder', '/tmp/my-folder', '');
    const readEntries = vi
      .fn()
      .mockImplementationOnce((done) => done([{ name: 'report.pdf', isDirectory: false }]))
      .mockImplementationOnce((done) => done([{ name: 'nested', isDirectory: true }]))
      .mockImplementationOnce((done) => done([]));
    const entry = { name: 'my-folder', isDirectory: true, createReader: () => ({ readEntries }) };
    const dataTransfer = fileTransfer(
      [folder],
      [{ kind: 'file', getAsFile: () => folder, webkitGetAsEntry: () => entry }]
    );
    fireEvent.drop(screen.getByRole('log'), { dataTransfer });
    await screen.findByRole('button', { name: 'Remove attachment my-folder/' });
    expect(screen.queryByRole('button', { name: 'Remove attachment my-folder' })).toBeNull();
    expect(readEntries).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Enter' });
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalledOnce());
    expect(vi.mocked(api.submitPrompt).mock.calls[0][0]).toEqual({
      submissionId: expect.any(String),
      sessionId: 'a',
      text: expect.stringContaining('/tmp/my-folder'),
    });
    const text = vi.mocked(api.submitPrompt).mock.calls[0][0].text;
    expect(text).toContain('report.pdf');
    expect(text).toContain('nested/');
  });

  it('uses the Electron path accessor for a folder even when legacy File.path is absent', async () => {
    const folder = new File([], 'modern-folder');
    Object.assign(window.electronAPI, { plugins: { getPathForFile: () => '/tmp/modern-folder' } });
    await mount();
    fireEvent.drop(screen.getByRole('log'), {
      dataTransfer: fileTransfer(
        [folder],
        [
          {
            kind: 'file',
            getAsFile: () => folder,
            webkitGetAsEntry: () => ({
              name: 'modern-folder',
              isDirectory: true,
              createReader: () => ({
                readEntries: (done: (entries: unknown[]) => void) => done([]),
              }),
            }),
          },
        ]
      ),
    });
    await screen.findByRole('button', { name: 'Remove attachment modern-folder/' });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringContaining('/tmp/modern-folder'),
      })
    );
  });

  it('keeps distinct files with the same name when combining transfer items and FileList', async () => {
    await mount();
    const first = localFile('same.bin', '/tmp/one/same.bin');
    const second = localFile('same.bin', '/tmp/two/same.bin');
    fireEvent.drop(screen.getByRole('log'), {
      dataTransfer: fileTransfer(
        [first, second],
        [
          {
            kind: 'file',
            getAsFile: () => first,
            webkitGetAsEntry: () => ({ name: 'same.bin', isDirectory: false }),
          },
        ]
      ),
    });
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Remove attachment same.bin' })).toHaveLength(2)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalledOnce());
    const text = vi.mocked(api.submitPrompt).mock.calls[0][0].text;
    expect(text).toContain('/tmp/one/same.bin');
    expect(text).toContain('/tmp/two/same.bin');
  });

  it('falls back to FileList if a transfer item accessor throws', async () => {
    await mount();
    const file = localFile('fallback.bin', '/tmp/fallback.bin');
    fireEvent.drop(screen.getByRole('log'), {
      dataTransfer: fileTransfer(
        [file],
        [
          {
            kind: 'file',
            getAsFile: () => {
              throw new Error('Unavailable');
            },
            webkitGetAsEntry: () => {
              throw new Error('Unavailable');
            },
          },
        ]
      ),
    });
    await screen.findByRole('button', { name: 'Remove attachment fallback.bin' });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringContaining('/tmp/fallback.bin'),
      })
    );
  });

  it('pastes an image from items, stages its bytes, and submits the Hermes attachment ID', async () => {
    const attachmentId = `sha256:${'a'.repeat(64)}`;
    const saveClipboardFile = vi.fn(async () => ({
      success: true,
      attachmentId,
      filePath: attachmentId,
    }));
    Object.assign(window.electronAPI, { filesystem: { saveClipboardFile } });
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    const image = new File(['image bytes'], 'clipboard.png', { type: 'image/png' });
    expect(
      fireEvent.paste(input, {
        clipboardData: fileTransfer([], [{ kind: 'file', getAsFile: () => image }]),
      })
    ).toBe(false);
    await screen.findByRole('button', { name: 'Remove attachment clipboard.png' });
    send('Describe this');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringContaining('Describe this'),
        attachmentIds: [attachmentId],
      })
    );
    expect(saveClipboardFile).toHaveBeenCalledWith('clipboard.png', 'aW1hZ2UgYnl0ZXM=');
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
    expect(screen.queryByRole('button', { name: 'Remove attachment clipboard.png' })).toBeNull();
  });

  it('leaves text paste alone and submits pathless file metadata when no importer is available', async () => {
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    expect(
      fireEvent.paste(input, { clipboardData: { files: [], items: [], types: ['text/plain'] } })
    ).toBe(true);
    fireEvent.drop(input, {
      dataTransfer: fileTransfer([
        new File(['abc'], 'browser.bin', { type: 'application/x-custom' }),
      ]),
    });
    await screen.findByRole('button', { name: 'Remove attachment browser.bin' });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringContaining('application/x-custom'),
      })
    );
    expect(vi.mocked(api.submitPrompt).mock.calls[0][0].text).toContain('browser.bin');
    expect(vi.mocked(api.submitPrompt).mock.calls[0][0].text).toContain('3');
  });

  it('retains the draft and attachments when importing fails, and supports retry', async () => {
    const attachmentId = `sha256:${'b'.repeat(64)}`;
    const saveClipboardFile = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: 'Attachment storage unavailable' })
      .mockResolvedValue({ success: true, attachmentId });
    Object.assign(window.electronAPI, { filesystem: { saveClipboardFile } });
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.paste(input, {
      clipboardData: fileTransfer([new File(['hello'], 'note.txt', { type: 'text/plain' })]),
    });
    await screen.findByRole('button', { name: 'Remove attachment note.txt' });
    send('Read this');
    expect(await screen.findByText('Attachment storage unavailable')).toBeTruthy();
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect((input as HTMLTextAreaElement).value).toBe('Read this');
    expect(screen.getByRole('button', { name: 'Remove attachment note.txt' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringContaining('Read this'),
        attachmentIds: [attachmentId],
      })
    );
  });

  it('restores the actual completed Bot reply after a lost ACK without a second dispatch', async () => {
    await mount();
    vi.mocked(api.submitPrompt).mockRejectedValueOnce(new Error('acknowledgement lost'));
    api.getPromptReceipt = vi.fn(async ({ submissionId }) => ({
      submissionId: submissionId!,
      status: 'terminal' as const,
      outcome: 'completed',
    }));
    vi.mocked(api.getHistory).mockResolvedValue([
      { role: 'user', content: 'Check this once', rowId: 2 },
      { role: 'assistant', content: 'Canonical result', rowId: 3 },
    ]);
    send('Check this once');
    expect(await screen.findByText('Canonical result')).toBeTruthy();
    expect(screen.getAllByText('Check this once')).toHaveLength(1);
    expect(api.submitPrompt).toHaveBeenCalledOnce();
    expect(api.getPromptReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        submissionId: vi.mocked(api.submitPrompt).mock.calls[0][0].submissionId,
      })
    );
  });

  it('keeps a Bot draft while delivery cannot be confirmed and checks the original ID on retry', async () => {
    await mount();
    vi.mocked(api.submitPrompt).mockRejectedValueOnce(new Error('acknowledgement lost'));
    api.getPromptReceipt = vi.fn(async ({ submissionId }) => ({
      submissionId: submissionId!,
      status: 'unknown' as const,
    }));
    send('Verify delivery');
    expect(await screen.findByText(/Delivery is unconfirmed/)).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      'Verify delivery'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.getPromptReceipt).toHaveBeenCalledTimes(2));
    expect(api.submitPrompt).toHaveBeenCalledOnce();
  });

  it('retains chips on a rejected prompt and only clears submitted attachments after success', async () => {
    const receipt = deferred<{ accepted: true }>();
    vi.mocked(api.submitPrompt)
      .mockRejectedValueOnce(new Error('Send rejected'))
      .mockImplementationOnce(() => receipt.promise);
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.drop(input, {
      dataTransfer: fileTransfer([localFile('first.bin', '/tmp/first.bin')]),
    });
    await screen.findByRole('button', { name: 'Remove attachment first.bin' });
    send('Keep this');
    expect(await screen.findByText('Send rejected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove attachment first.bin' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalledTimes(2));
    const [[first], [retry]] = vi.mocked(api.submitPrompt).mock.calls;
    expect(retry.submissionId).toEqual(expect.any(String));
    expect(retry.submissionId).toBe(first.submissionId);
    fireEvent.drop(input, { dataTransfer: fileTransfer([localFile('next.bin', '/tmp/next.bin')]) });
    await screen.findByRole('button', { name: 'Remove attachment next.bin' });
    fireEvent.change(input, { target: { value: 'Next message' } });
    await act(async () => receipt.resolve({ accepted: true }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Remove attachment first.bin' })).toBeNull()
    );
    expect(screen.getByRole('button', { name: 'Remove attachment next.bin' })).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe('Next message');
  });

  it('discards directory reads that finish after switching to another Bot', async () => {
    await mount();
    let finish!: (entries: unknown[]) => void;
    fireEvent.drop(screen.getByRole('log'), {
      dataTransfer: fileTransfer(
        [],
        [
          {
            kind: 'file',
            getAsFile: () => null,
            webkitGetAsEntry: () => ({
              name: 'late-folder',
              isDirectory: true,
              createReader: () => ({
                readEntries: (done: typeof finish) => {
                  finish = done;
                },
              }),
            }),
          },
        ]
      ),
    });
    choose('Beta');
    await timeline().findByText('History b');
    await act(async () => finish([]));
    expect(screen.queryByRole('button', { name: 'Remove attachment late-folder/' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start hands-free voice' })).toBeTruthy();
  });

  it('keeps attachments and dictated text pending until the user sends', async () => {
    const { voice, recognition } = installVoiceInput();
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.drop(input, {
      dataTransfer: fileTransfer([localFile('voice.bin', '/tmp/voice.bin')]),
    });
    await screen.findByRole('button', { name: 'Remove attachment voice.bin' });
    fireEvent.change(input, { target: { value: 'Separate draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    await act(async () => recognition.resolve({ ok: true, transcript: 'Review this file' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect((input as HTMLTextAreaElement).value).toBe('Separate draft\nReview this file');
    expect(screen.getByRole('button', { name: 'Remove attachment voice.bin' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringContaining('/tmp/voice.bin'),
      })
    );
    expect((input as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByRole('button', { name: 'Remove attachment voice.bin' })).toBeNull();
  });

  it('retains dictated text while a folder listing is pending, then sends both explicitly', async () => {
    const { voice, recognition } = installVoiceInput();
    await mount();
    let finish!: (entries: unknown[]) => void;
    fireEvent.drop(screen.getByRole('log'), {
      dataTransfer: fileTransfer(
        [],
        [
          {
            kind: 'file',
            getAsFile: () => null,
            webkitGetAsEntry: () => ({
              name: 'voice-folder',
              isDirectory: true,
              createReader: () => ({
                readEntries: (done: typeof finish) => {
                  finish = done;
                },
              }),
            }),
          },
        ]
      ),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    await act(async () => recognition.resolve({ ok: true, transcript: 'Review this folder' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish([]));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringContaining('voice-folder/'),
      })
    );
    expect(screen.queryByRole('button', { name: 'Remove attachment voice-folder/' })).toBeNull();
  });

  it('keeps a folder reference when its directory listing fails', async () => {
    await mount();
    const folder = localFile('unreadable', '/tmp/unreadable', '');
    fireEvent.drop(screen.getByRole('log'), {
      dataTransfer: fileTransfer(
        [folder],
        [
          {
            kind: 'file',
            getAsFile: () => folder,
            webkitGetAsEntry: () => ({
              name: 'unreadable',
              isDirectory: true,
              createReader: () => {
                throw new Error('Listing denied');
              },
            }),
          },
        ]
      ),
    });
    await screen.findByRole('button', { name: 'Remove attachment unreadable/' });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringContaining('/tmp/unreadable'),
      })
    );
  });

  it('creates a projectless Bot thread for attachments without text or a DataTransfer item API', async () => {
    api.listSessions = vi.fn(async () => []);
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    const dataTransfer = { files: [localFile('new.bin', '/tmp/new.bin')], types: ['Files'] };
    fireEvent.drop(input, { dataTransfer });
    await screen.findByRole('button', { name: 'Remove attachment new.bin' });
    fireEvent.drop(input, { dataTransfer });
    await act(async () => {});
    expect(screen.getAllByRole('button', { name: 'Remove attachment new.bin' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'created',
        text: expect.stringContaining('/tmp/new.bin'),
      })
    );
    expect(api.createSession).toHaveBeenCalledWith({
      workspaceKind: 'projectless',
      title: 'Bot Chat',
      profile: 'alpha',
    });
  });

  it('does not submit or create a thread after unmount during attachment import', async () => {
    const staged = deferred<{ success: boolean; attachmentId: string }>();
    const saveClipboardFile = vi.fn(() => staged.promise);
    Object.assign(window.electronAPI, { filesystem: { saveClipboardFile } });
    api.listSessions = vi.fn(async () => []);
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    const input = await screen.findByRole('textbox', { name: 'Message' });
    await screen.findByRole('button', { name: 'Select Bot Alpha' });
    await waitFor(() => expect(input.hasAttribute('disabled')).toBe(false));
    fireEvent.drop(input, {
      dataTransfer: fileTransfer([new File(['hello'], 'note.txt', { type: 'text/plain' })]),
    });
    await screen.findByRole('button', { name: 'Remove attachment note.txt' });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(saveClipboardFile).toHaveBeenCalledOnce());
    view.unmount();
    await act(async () =>
      staged.resolve({ success: true, attachmentId: `sha256:${'c'.repeat(64)}` })
    );
    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('uses a quiet microphone action whose listening state stays separate from the primary', async () => {
    render(<style>{botShellStyles}</style>);
    const { voice, recognition } = installVoiceInput();
    await mount();
    const mic = screen.getByRole('button', { name: 'Start dictation' });
    expect(mic.querySelector('svg')).toBeTruthy();
    expect(mic.getAttribute('data-listening')).toBe('false');
    expect(screen.getByRole('button', { name: 'Start hands-free voice' })).toBe(
      mic.nextElementSibling
    );
    fireEvent.click(mic);
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    expect(mic.getAttribute('data-listening')).toBe('true');
    await act(async () => recognition.resolve({ ok: true, transcript: 'A spoken prompt' }));
    expect(mic.getAttribute('data-listening')).toBe('false');
    expect(screen.getByRole('button', { name: 'Send' })).toBe(mic.nextElementSibling);
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('opens focused modal search with Cmd/Ctrl+K and clears it after selecting a result', async () => {
    await mount();
    const rail = screen.getByRole('complementary', { name: 'Bots' });
    const topbar = rail.querySelector<HTMLElement>('[data-shell-sidebar-topbar]')!;
    const collapse = within(topbar).getByRole('button', { name: 'Collapse sidebar' });
    collapse.focus();
    expect(screen.getByRole('button', { name: 'Search Bots & groups', exact: true })).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const dialog = screen.getByRole('dialog', { name: 'Search Bots & groups' });
    expect(rail.contains(dialog)).toBe(false);
    const input = screen.getByRole('searchbox');
    expect(input).toBe(document.activeElement);
    fireEvent.change(input, { target: { value: 'Beta' } });
    expect(within(dialog).queryByRole('option', { name: /Alpha/ })).toBeNull();
    expect(within(rail).getByRole('button', { name: 'Select Bot Alpha' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('option', { name: /Beta/ }));
    expect(screen.queryByRole('dialog', { name: 'Search Bots & groups' })).toBeNull();
    expect(await timeline().findByText('History b')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true });
    const reopened = screen.getByRole('searchbox');
    expect(reopened).toBe(document.activeElement);
    expect(reopened).toHaveProperty('value', '');
    fireEvent.keyDown(reopened, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Select Bot Alpha' })).toBeTruthy();
    expect(document.activeElement).toBe(collapse);
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });

  it('opens modal search through the keyboard shortcut while keeping the Bots rail collapsed', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    const rail = screen.getByRole('complementary', { name: 'Bots' });
    expect(rail.getAttribute('data-collapsed')).toBe('true');
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(rail.getAttribute('data-collapsed')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Beta' } });
    const dialog = screen.getByRole('dialog', { name: 'Search Bots & groups' });
    expect(rail.contains(dialog)).toBe(false);
    expect(within(dialog).queryByRole('option', { name: /Alpha/ })).toBeNull();
    expect(within(rail).getByRole('button', { name: 'Select Bot Alpha' })).toBeTruthy();
  });

  it('clears modal search without closing it and localizes the controls', async () => {
    render(<BotShell language="zh" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('button', { name: '选择 Bot Alpha' });
    const collapse = screen.getByRole('button', { name: '收起侧栏' });
    collapse.focus();
    expect(screen.getByRole('button', { name: '新建 Bot / 群聊', exact: true }).textContent).toBe(
      ''
    );
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const dialog = screen.getByRole('dialog', { name: '搜索 Bot 与群组' });
    const input = within(dialog).getByRole('searchbox');
    expect(input.getAttribute('placeholder')).toBe('搜索 Bot 与群组…');
    fireEvent.change(input, { target: { value: 'Beta' } });
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(within(dialog).getByRole('searchbox')).toBe(input);
    expect(input).toHaveProperty('value', '');
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole('button', { name: '清除搜索' })).toBeNull();
    expect(screen.getByRole('button', { name: '选择 Bot Alpha' })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(document.activeElement).toBe(collapse);
  });

  it('opens one keyboard-accessible creation menu from the top bar', async () => {
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Chief', null), profile('Alpha', 'alpha'), profile('Beta', 'beta')],
    }));
    await mount();
    const topbar = document.querySelector<HTMLElement>('[data-shell-sidebar-topbar]')!;
    const section = topbar;
    const trigger = within(section).getByRole('button', { name: 'New Bot / Group', exact: true });
    fireEvent.click(trigger);
    const menu = within(section).getByRole('menu', { name: 'New Bot / Group' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual(['New Bot', 'New Group']);
    expect(within(menu).getByRole('menuitem', { name: 'New Group' })).toHaveProperty(
      'disabled',
      true
    );
    expect(within(menu).queryByRole('menuitem', { name: /Chief/i })).toBeNull();
    expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: 'New Bot' }));
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: 'New Bot' }));
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('collapses to Orb navigation after dismissing search and opens a centered creation modal', async () => {
    render(<style>{botShellStyles}</style>);
    await mount();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Alpha' } });
    expect(
      within(screen.getByRole('dialog', { name: 'Search Bots & groups' })).queryByRole('option', {
        name: /Beta/,
      })
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Select Bot Beta' })).toBeTruthy();
    const rail = screen.getByRole('complementary', { name: 'Bots' });
    expect(getComputedStyle(rail).width).toBe('276px');
    expect(rail.getAttribute('data-collapsed')).toBe('false');
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(rail.getAttribute('data-collapsed')).toBe('true');
    expect(getComputedStyle(rail).width).toBe('86px');
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Conversation scope' })).toBeNull();
    expect(within(rail).queryByRole('heading', { name: 'Bots' })).toBeNull();
    const beta = screen.getByRole('button', { name: 'Select Bot Beta' });
    fireEvent.click(beta);
    expect(await timeline().findByText('History b')).toBeTruthy();
    expect(beta.getAttribute('aria-current')).toBe('true');
    expect(
      screen.getByRole('button', { name: 'Back to Workbench' }).closest('.shell-bottom-dock')
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Settings · ⌘,' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group', exact: true }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Bot' }));
    expect(rail.getAttribute('data-collapsed')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Display name (optional)' })).toBe(
      document.activeElement
    );
    expect(screen.getByRole('dialog', { name: 'Create Bot' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Search Bots & groups', exact: true }));
    expect(screen.getByRole('searchbox')).toHaveProperty('value', '');
  });

  it('uses a temporary narrow rail and restores the wide preference across resizes', async () => {
    const originalWidth = window.innerWidth;
    const resize = (width: number) => {
      Object.assign(window, { innerWidth: width });
      fireEvent.resize(window);
    };
    try {
      resize(480);
      render(<style>{botShellStyles}</style>);
      await mount();
      const rail = screen.getByRole('complementary', { name: 'Bots' });
      expect(getComputedStyle(rail).width).toBe('86px');
      expect(readBotPanelState().sidebarCollapsed).toBe(false);
      expect(screen.queryByRole('group', { name: 'Send as' })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
      resize(640);
      choose('Beta');
      await timeline().findByText('History b');
      expect(rail.dataset.collapsed).toBe('false');
      fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
      expect(rail.dataset.collapsed).toBe('true');
      expect(readBotPanelState().sidebarCollapsed).toBe(false);
      resize(641);
      expect(rail.dataset.collapsed).toBe('false');
      resize(640);
      expect(rail.dataset.collapsed).toBe('true');
    } finally {
      resize(originalWidth);
    }
  });

  it('reveals the Chief once in a narrow window without reopening the wide rail', async () => {
    const originalWidth = window.innerWidth;
    const props = { language: 'en' as const, onSwitchToWorkbench: vi.fn() };
    const view = render(<BotShell {...props} />);
    await screen.findByRole('button', { name: /Select Bot Alpha/ });
    const rail = screen.getByRole('complementary', { name: 'Bots' });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    try {
      Object.assign(window, { innerWidth: 480 });
      fireEvent.resize(window);
      view.rerender(<BotShell {...props} chiefRevealRequest={1} />);
      expect(rail.dataset.collapsed).toBe('false');
      expect(readBotPanelState().sidebarCollapsed).toBe(true);
    } finally {
      Object.assign(window, { innerWidth: originalWidth });
      fireEvent.resize(window);
    }
    expect(rail.dataset.collapsed).toBe('true');
    view.rerender(<BotShell {...props} chiefRevealRequest={2} />);
    expect(rail.dataset.collapsed).toBe('false');
    expect(readBotPanelState().sidebarCollapsed).toBe(false);
  });

  it('shows a jump to bottom button only beyond 160 pixels and scrolls smoothly', async () => {
    await mount();
    const log = screen.getByRole('log', { name: 'Alpha' });
    Object.defineProperty(log, 'scrollHeight', { value: 1000 });
    Object.defineProperty(log, 'clientHeight', { value: 200 });
    const scrollTo = vi.fn();
    log.scrollTo = scrollTo;
    log.scrollTop = 639;
    fireEvent.scroll(log);
    fireEvent.click(screen.getByRole('button', { name: 'Jump to bottom' }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' });
    log.scrollTop = 640;
    fireEvent.scroll(log);
    expect(screen.queryByRole('button', { name: 'Jump to bottom' })).toBeNull();
  });

  it('restores a timeline scroll position when switching back to a Bot', async () => {
    await mount();
    const alpha = screen.getByRole('log', { name: 'Alpha' });
    Object.defineProperty(alpha, 'scrollHeight', { value: 1000 });
    Object.defineProperty(alpha, 'clientHeight', { value: 200 });
    alpha.scrollTop = 320;
    fireEvent.scroll(alpha);
    choose('Beta');
    await timeline().findByText('History b');
    choose('Alpha');
    await timeline().findByText('History a');
    expect(screen.getByRole('log', { name: 'Alpha' }).scrollTop).toBe(320);
  });

  it('restores the selected Bot after reload', async () => {
    await mount();
    choose('Beta');
    cleanup();
    await mount();
    expect(screen.getByRole('button', { name: /Select Bot Beta/, current: true })).toBeTruthy();
  });

  it('owns Cmd/Ctrl+B only in Bots outside editable fields and cleans up on unmount', async () => {
    await mount();
    const globalShortcut = vi.fn();
    window.addEventListener('keydown', globalShortcut);
    try {
      const rail = screen.getByRole('complementary', { name: 'Bots' });
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), {
        key: 'b',
        metaKey: true,
      });
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'b', ctrlKey: true });
      fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
      const editor = document.createElement('div');
      editor.contentEditable = 'true';
      editor.setAttribute('contenteditable', 'true');
      const child = editor.appendChild(document.createElement('span'));
      rail.appendChild(editor);
      fireEvent.keyDown(child, { key: 'b', metaKey: true });
      editor.remove();
      const takeover = rail.appendChild(document.createElement('dialog'));
      takeover.className = 'bot-desktop-modal';
      const guest = takeover.appendChild(document.createElement('canvas'));
      for (const key of ['b', 'k', 't']) {
        expect(fireEvent.keyDown(guest, { key, ctrlKey: true, shiftKey: key === 't' })).toBe(true);
      }
      takeover.remove();
      expect(rail.getAttribute('data-collapsed')).toBe('false');
      globalShortcut.mockClear();
      expect(fireEvent.keyDown(window, { key: 'b', metaKey: true })).toBe(false);
      expect(rail.getAttribute('data-collapsed')).toBe('true');
      expect(globalShortcut).not.toHaveBeenCalled();
      fireEvent.keyDown(window, { key: 'B', ctrlKey: true });
      expect(rail.getAttribute('data-collapsed')).toBe('false');
      fireEvent.keyDown(window, { key: 'b', metaKey: true, altKey: true });
      fireEvent.keyDown(window, { key: 'b', metaKey: true, repeat: true });
      expect(rail.getAttribute('data-collapsed')).toBe('false');
      cleanup();
      globalShortcut.mockClear();
      fireEvent.keyDown(window, { key: 'b', metaKey: true });
      expect(globalShortcut).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('keydown', globalShortcut);
    }
  });

  it('shows live group bio cards on hover and focus without intercepting clicks', async () => {
    render(<style>{botShellStyles}</style>);
    api.listSessions = vi.fn(async () => [
      session('a', 'alpha'),
      { ...session('team', 'alpha'), isGroup: true, title: 'Research circle' },
    ]);
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    const group = screen.getByRole('button', { name: 'Select Bot Research circle' });
    fireEvent.mouseEnter(group);
    let bio = screen.getByRole('tooltip');
    expect(getComputedStyle(bio).position).toBe('fixed');
    expect(getComputedStyle(bio).pointerEvents).toBe('none');
    expect(bio.textContent).toContain('Research circle');
    expect(within(bio).queryByText('Group')).toBeNull();
    expect(within(bio).queryByText('Online')).toBeNull();
    expect(bio.querySelector('.bot-bio-status')).toBeNull();
    expect(group.getAttribute('aria-describedby')).toBe(bio.id);
    await act(async () => emit('message.start', 'team', {}));
    expect(within(bio).getByText('Running')).toBeTruthy();
    expect(group.querySelector('[data-bot-orb]')?.getAttribute('data-running')).toBe('true');
    fireEvent.mouseLeave(group);
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => group.focus());
    bio = screen.getByRole('tooltip');
    expect(bio.textContent).toContain('Research circle');
    fireEvent.keyDown(group, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => group.blur());
    act(() => group.focus());
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('keeps the collapsed selected Orb listening only for its live voice request', async () => {
    const { voice, recognition } = installVoiceInput();
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    const orb = screen
      .getByRole('button', { name: 'Select Bot Alpha' })
      .querySelector('[data-bot-orb]')!;
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    expect(orb.getAttribute('data-listening')).toBe('true');
    await act(async () => recognition.resolve({ ok: true, transcript: 'Voice turn' }));
    expect(orb.getAttribute('data-running')).toBe('false');
    expect(orb.getAttribute('data-listening')).toBe('false');
    expect(document.querySelector('.bot-composer-mic')?.getAttribute('data-listening')).toBe(
      'false'
    );
  });

  it.each(['en', 'zh'] as const)(
    'inspects only an existing session with a supplied %s callback',
    async (language) => {
      const inspect = vi.fn();
      const view = render(
        <BotShell
          language={language}
          onSwitchToWorkbench={vi.fn()}
          onInspectInWorkbench={inspect}
        />
      );
      const label = language === 'zh' ? '在工作台检视' : 'Inspect in Workbench';
      const button = await screen.findByRole('button', { name: label });
      expect(button.getAttribute('title')).toBe(label);
      expect(button.getAttribute('data-bot-topbar-inspect')).toBe('true');
      fireEvent.click(button);
      expect(inspect).toHaveBeenCalledWith('a');
      fireEvent.click(screen.getByRole('button', { name: /Beta/ }));
      await waitFor(() => expect(api.getHistory).toHaveBeenCalledWith('b'));
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(inspect).toHaveBeenLastCalledWith('b');
      view.rerender(<BotShell language={language} onSwitchToWorkbench={vi.fn()} />);
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
  );

  it('hides Inspect for Bots without a session until the first conversation exists', async () => {
    api.listSessions = vi.fn(async () => []);
    const inspect = vi.fn();
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} onInspectInWorkbench={inspect} />);
    await screen.findByRole('heading', { name: 'Alpha' });
    expect(screen.queryByRole('button', { name: 'Inspect in Workbench' })).toBeNull();
    send('Create a thread');
    const button = await screen.findByRole('button', { name: 'Inspect in Workbench' });
    fireEvent.click(button);
    expect(inspect).toHaveBeenCalledWith('created');
  });

  it('renders compact assistant and digest Markdown with adjacent timestamps', async () => {
    const timestamp = '2026-11-27T13:44:00Z';
    api.getHistory = vi.fn(async () => [
      {
        role: 'assistant',
        timestamp,
        content:
          '## Plan\r\n\r\n\r\n**Clear** steps with `inline` code.\n\n- First\n- Second\n\n1. Ordered\n\n> Quote\n\n[Reference](https://example.com)\n\n```ts\nconst a = 1;\n\n\n\nconst b = 2;\n```',
      },
      { role: 'system', timestamp, content: '**Digest**\n\n\n- Result' },
      { role: 'user', timestamp, content: 'My plain message' },
    ]);
    await mount();
    const assistant = timeline().getByRole('heading', { name: 'Plan' }).closest('article')!;
    expect(assistant.classList.contains('bot-message--assistant')).toBe(true);
    expect(assistant.querySelector('strong')?.textContent).toBe('Clear');
    expect(assistant.querySelector('ul')?.children).toHaveLength(2);
    expect(assistant.querySelector('ol li')?.textContent).toBe('Ordered');
    expect(assistant.querySelector('blockquote')?.textContent).toContain('Quote');
    expect(assistant.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(
      assistant.querySelector('[data-markdown-copy-text]')?.getAttribute('data-markdown-copy-text')
    ).toBe('const a = 1;\n\n\n\nconst b = 2;');
    expect(assistant.querySelector('.bot-message-label, time')).toBeNull();
    const turn = assistant.closest('.bot-turn')!;
    const time = turn.querySelector('time.bot-turn-time')!;
    expect(time.textContent).toBe(formatRelativeTime(timestamp, 'en'));
    expect(time.getAttribute('title')).toBe(
      new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(timestamp))
    );
    expect(time.getAttribute('datetime')).toBe(timestamp);
    expect(time.hasAttribute('data-message-time-outside')).toBe(true);
    expect(time.closest('article')).toBeNull();
    const digest = timeline().getByRole('article', { name: 'System update' });
    expect(digest.querySelector('.bot-markdown strong')?.textContent).toBe('Digest');
    expect(digest.querySelector('li')?.textContent).toBe('Result');
    expect(timeline().getByText('My plain message').closest('article')?.className).toContain(
      'bot-message--user'
    );
    await act(async () => emit('message.delta', 'a', { text: '**Live**\n\n\ntext' }));
    expect(timeline().getByText('Live').tagName).toBe('STRONG');
  });

  it('sends with Enter and preserves Shift+Enter and IME composition with a clean composer', async () => {
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'First line\nSecond line' } });
    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true })).toBe(true);
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(screen.queryByText('Enter to send · Shift+Enter for new line')).toBeNull();
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringMatching(/^First line\nSecond line\n\n<oria-bot-delegation-context>/),
      })
    );
  });

  it('switches the focused empty Bot composer to Send and auto-submits hands-free native voice', async () => {
    const { voice, recognition, previews } = installVoiceInput();
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.focus(input);
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'Start hands-free voice' })).toBeNull();
    fireEvent.blur(input);

    fireEvent.click(screen.getByRole('button', { name: 'Start hands-free voice' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    const requestId = voice.startWithPreview.mock.calls[0][0];
    act(() => previews.forEach((receive) => receive({ requestId, text: 'Hands-free' })));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    await act(async () => recognition.resolve({ ok: true, transcript: 'Hands-free prompt' }));
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledExactlyOnceWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringMatching(
          /^Hands-free prompt\n\n<oria-bot-delegation-context>\n\{[^\n]+\}\n<\/oria-bot-delegation-context>$/
        ),
      })
    );
    expect(previews.size).toBe(0);
    expect(timeline().getAllByText('Hands-free prompt')).toHaveLength(1);
    await waitFor(() => expect(input).toHaveProperty('value', ''));
  });

  it('auto-submits the final browser transcript when the native bridge is absent', async () => {
    useAppStore.setState((state) => ({
      settings: { ...state.settings, voiceDictationEnabled: true, voiceTranscriptionEndpoint: '' },
    }));
    const recognition = {
      start: vi.fn(),
      abort: vi.fn(),
      onend: null as (() => void) | null,
      onresult: null as
        | ((event: {
            resultIndex: number;
            results: { isFinal: boolean; 0: { transcript: string } }[];
          }) => void)
        | null,
    };
    vi.stubGlobal('SpeechRecognition', function () {
      return recognition;
    });
    try {
      await mount();
      fireEvent.click(screen.getByRole('button', { name: 'Start hands-free voice' }));
      expect(recognition.start).toHaveBeenCalledOnce();
      await act(async () => {
        recognition.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript: 'Browser prompt' } }],
        });
      });
      expect(api.submitPrompt).not.toHaveBeenCalled();
      const finish = recognition.onend;
      await act(async () => finish?.());
      // A late callback from the same capture must not submit a second turn.
      await act(async () => finish?.());
      await waitFor(() =>
        expect(api.submitPrompt).toHaveBeenCalledExactlyOnceWith({
          submissionId: expect.any(String),
          sessionId: 'a',
          text: expect.stringMatching(
            /^Browser prompt\n\n<oria-bot-delegation-context>\n\{[^\n]+\}\n<\/oria-bot-delegation-context>$/
          ),
        })
      );
      expect(timeline().getAllByText('Browser prompt')).toHaveLength(1);
      expect(screen.getByRole('textbox', { name: 'Message' })).toHaveProperty('value', '');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('starts dictation without textarea focus and appends only its matching final transcript', async () => {
    const { voice, recognition, previews } = installVoiceInput();
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' });
    expect(document.activeElement).not.toBe(input);
    const mic = screen.getByRole('button', { name: 'Start dictation' });
    expect(mic.getAttribute('type')).toBe('button');
    expect(mic.hasAttribute('data-bot-voice-toggle')).toBe(true);
    expect(mic).toBe(document.querySelector('.bot-composer-mic'));
    expect(mic.querySelector('svg')).toBeTruthy();
    expect(mic.nextElementSibling).toBe(
      screen.getByRole('button', { name: 'Start hands-free voice' })
    );
    fireEvent.click(mic);
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    const requestId = voice.startWithPreview.mock.calls[0][0];
    expect(voice.start).not.toHaveBeenCalled();
    act(() =>
      previews.forEach((receive) => receive({ requestId: 'other', text: 'Wrong preview' }))
    );
    expect(screen.queryByText('Wrong preview')).toBeNull();
    act(() => previews.forEach((receive) => receive({ requestId, text: 'Live partial' })));
    expect(screen.getByText('Live partial').closest('.bot-voice-preview')).toBeTruthy();
    expect(document.querySelector('.bot-composer-mic')?.getAttribute('data-listening')).toBe(
      'true'
    );
    expect(document.querySelector('.bot-header .bot-orb')?.getAttribute('data-listening')).toBe(
      'true'
    );
    await act(async () => recognition.resolve({ ok: true, transcript: '  Spoken prompt  ' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect((input as HTMLTextAreaElement).value).toBe('Spoken prompt');
    expect(screen.queryByText('Live partial')).toBeNull();
    expect(previews.size).toBe(0);
    expect(voice.cancel).not.toHaveBeenCalled();
  });

  it('finishes dictation on a second click and keeps its final text editable', async () => {
    const { voice, recognition } = installVoiceInput();
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Finish dictation' }));
    await waitFor(() => expect(voice.stop).toHaveBeenCalledOnce());
    expect(document.querySelector('[data-bot-voice-toggle]')?.getAttribute('data-listening')).toBe(
      'false'
    );
    expect(screen.getByText('Finishing recognition…')).toBeTruthy();
    expect(api.submitPrompt).not.toHaveBeenCalled();
    await act(async () => recognition.resolve({ ok: true, transcript: 'Final spoken text' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      'Final spoken text'
    );
  });

  it('honors a second mic click while native availability is still pending', async () => {
    const { voice, recognition } = installVoiceInput();
    const available = deferred<boolean>();
    voice.isAvailable.mockImplementation(() => available.promise);
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish dictation' }));
    expect(voice.stop).not.toHaveBeenCalled();
    await act(async () => available.resolve(true));
    expect(voice.startWithPreview).toHaveBeenCalledOnce();
    expect(voice.stop).toHaveBeenCalledOnce();
    await act(async () => recognition.resolve({ ok: true, transcript: 'Early stop prompt' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      'Early stop prompt'
    );
  });

  it('does not start capture after typing cancels a pending availability check', async () => {
    const { voice } = installVoiceInput();
    const available = deferred<boolean>();
    voice.isAvailable.mockImplementation(() => available.promise);
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Keep typing' },
    });
    await act(async () => available.resolve(true));
    expect(voice.startWithPreview).not.toHaveBeenCalled();
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(document.querySelector('.bot-composer-mic')?.getAttribute('data-listening')).toBe(
      'false'
    );
  });

  it('appends dictation to the typed draft without submitting either', async () => {
    const { voice, recognition } = installVoiceInput();
    await mount();
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'A separate draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    await act(async () => recognition.resolve({ ok: true, transcript: 'Voice only' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(input.value).toBe('A separate draft\nVoice only');
  });

  it('retains a dictated draft for retry when an explicit send fails', async () => {
    const { voice, recognition } = installVoiceInput();
    api.submitPrompt = vi.fn(async () => {
      throw new Error('Voice send failed');
    });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    await act(async () => recognition.resolve({ ok: true, transcript: 'Retry spoken prompt' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Voice send failed')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      'Retry spoken prompt'
    );
  });

  it('shows rejected native recognition without sending and supports retry', async () => {
    const { voice } = installVoiceInput();
    voice.startWithPreview.mockRejectedValueOnce(new Error('Native process failed'));
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Voice recognition failed: Native process failed'
    );
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Start dictation' }).getAttribute('aria-pressed')
    ).toBe('false');
  });

  it('cancels a capture when native stop fails and ignores its late transcript', async () => {
    const { voice, recognition } = installVoiceInput();
    voice.stop.mockRejectedValueOnce(new Error('Stop failed'));
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Finish dictation' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Voice recognition failed: Stop failed'
    );
    expect(voice.cancel).toHaveBeenCalledOnce();
    await act(async () => recognition.resolve({ ok: true, transcript: 'Late stopped prompt' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('cancels voice when typing and ignores late previews and completion', async () => {
    const { voice, recognition, previews } = installVoiceInput();
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    const receive = [...previews][0];
    const requestId = voice.startWithPreview.mock.calls[0][0];
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Typed instead' },
    });
    expect(voice.cancel).toHaveBeenCalledOnce();
    expect(previews.size).toBe(0);
    act(() => receive({ requestId, text: 'Late preview' }));
    await act(async () => recognition.resolve({ ok: true, transcript: 'Do not send' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(screen.queryByText('Late preview')).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      'Typed instead'
    );
    expect(
      screen.getByRole('button', { name: 'Start dictation' }).getAttribute('aria-pressed')
    ).toBe('false');
  });

  it.each(['switch', 'unmount'] as const)(
    'cancels voice on %s without sending into another conversation',
    async (action) => {
      const { voice, recognition, previews } = installVoiceInput();
      const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
      await screen.findByRole('log');
      await timeline().findByText('History a');
      fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
      await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
      if (action === 'switch') {
        choose('Beta');
        await timeline().findByText('History b');
      } else view.unmount();
      expect(voice.cancel).toHaveBeenCalledOnce();
      expect(previews.size).toBe(0);
      await act(async () => recognition.resolve({ ok: true, transcript: 'Old Bot prompt' }));
      expect(api.submitPrompt).not.toHaveBeenCalled();
    }
  );

  it('resets voice presentation when the conversation changes without remounting', async () => {
    const { voice, recognition, previews } = installVoiceInput();
    const onTranscript = vi.fn(async () => {});
    const { result, rerender } = renderHook(
      ({ id }) =>
        useBotVoiceChat({
          language: 'en',
          conversationId: id,
          enabled: true,
          onTranscript,
        }),
      { initialProps: { id: 'a' } }
    );
    act(() => {
      void result.current.toggle();
    });
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    const requestId = voice.startWithPreview.mock.calls[0][0];
    act(() =>
      previews.forEach((receive) => receive({ requestId, text: 'Old conversation preview' }))
    );
    expect(result.current.listening).toBe(true);
    rerender({ id: 'b' });
    expect(result.current.listening).toBe(false);
    expect(result.current.preview).toBe('');
    expect(voice.cancel).toHaveBeenCalledOnce();
    await act(async () => recognition.resolve({ ok: true, transcript: 'Old result' }));
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('falls back to native start and does not send empty recognition results', async () => {
    const { voice, recognition } = installVoiceInput();
    delete (window.electronAPI.voiceInput as Partial<typeof voice>).startWithPreview;
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.start).toHaveBeenCalledOnce());
    await act(async () => recognition.resolve({ ok: true, transcript: ' \n ' }));
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Start dictation' })).toBeTruthy();
  });

  it('keeps the final transcript when a legacy bridge has no manual stop method', async () => {
    const { voice, recognition } = installVoiceInput();
    delete (window.electronAPI.voiceInput as Partial<typeof voice>).stop;
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(voice.startWithPreview).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Finish dictation' }));
    await act(async () =>
      recognition.resolve({ ok: true, transcript: 'Naturally finalized text' })
    );
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      'Naturally finalized text'
    );
    expect(voice.cancel).not.toHaveBeenCalled();
  });

  it('shows clear unavailable and recognition failure messages', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Voice recognition is unavailable on this device.'
    );
    const { recognition } = installVoiceInput();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await act(async () => recognition.resolve({ ok: false, error: 'Microphone denied' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Voice recognition failed: Microphone denied'
    );
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });
  it('shows profile-scoped settings and keeps a delayed receipt out of another Bot drawer', async () => {
    const alpha = deferred<ReturnType<typeof profileSettings>>();
    const describeProfile = vi.fn(({ profile: id }: { profile: string | null }) =>
      id === 'alpha' ? alpha.promise : Promise.resolve(profileSettings('beta'))
    );
    Object.assign(window.electronAPI, {
      oriaCoreRuntime: { describeProfile, configureProfile: vi.fn() },
    });
    await mount();
    openBotSettings();
    expect(describeProfile).toHaveBeenCalledWith({ profile: 'alpha' });
    choose('Beta');
    await timeline().findByText('History b');
    const betaDrawer = within(screen.getByRole('complementary', { name: 'Bot settings' }));
    expect(await betaDrawer.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      '# beta soul'
    );
    await act(async () => alpha.resolve(profileSettings('alpha')));
    expect(betaDrawer.getByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      '# beta soul'
    );
    expect(describeProfile).toHaveBeenCalledWith({ profile: 'beta' });
    choose('Alpha');
    const alphaDrawer = within(screen.getByRole('complementary', { name: 'Bot settings' }));
    expect(await alphaDrawer.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      '# alpha soul'
    );
  });
  it.each([
    {
      language: 'en' as const,
      all: 'All',
      direct: 'Direct',
      groups: 'Groups',
      badge: 'Group',
      select: 'Select Bot',
    },
    {
      language: 'zh' as const,
      all: '全部',
      direct: '单聊',
      groups: '群组',
      badge: '群组',
      select: '选择 Bot',
    },
  ])(
    'shows the primary hero before groups and searches all conversations with bilingual copy in $language',
    async ({ language, all, direct, groups, badge, select }) => {
      api.getProfileCatalog = vi.fn(async () => ({
        activeProfile: null,
        profiles: [profile('Alpha', 'alpha'), { ...profile('Beta', 'beta'), isGroup: true }],
      }));
      api.listSessions = vi.fn(async () => [
        session('a', 'alpha'),
        session('b', 'beta'),
        { ...session('g', 'alpha'), title: 'Research circle', conversationKind: 'group' },
      ]);
      render(<BotShell language={language} onSwitchToWorkbench={vi.fn()} />);
      const nav = within(await screen.findByRole('navigation', { name: 'Bots' }));
      await nav.findByRole('button', { name: `${select} Alpha` });
      expect(nav.getAllByRole('button', { name: new RegExp(`^${select} `) })).toHaveLength(3);
      expect(
        within(nav.getByRole('button', { name: `${select} Beta` })).queryByText(badge)
      ).toBeNull();
      expect(document.querySelector('.bot-scopes')).toBeNull();
      for (const label of [all, direct, groups])
        expect(screen.queryByRole('button', { name: label, exact: true })).toBeNull();
      const ordered = nav.getAllByRole('button', { name: new RegExp(`^${select} `) });
      expect(ordered[0].getAttribute('aria-label')).toBe(`${select} Alpha`);
      expect(ordered[0].classList.contains('bot-card--hero')).toBe(true);
      expect(ordered.slice(1).every((button) => !button.classList.contains('bot-card--hero'))).toBe(
        true
      );
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Research' } });
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getAllByRole('option')).toHaveLength(1);
      expect(dialog.getByRole('option', { name: /Research circle/ })).toBeTruthy();
      expect(dialog.queryByRole('option', { name: /Alpha/ })).toBeNull();
      expect(nav.getAllByRole('button', { name: new RegExp(`^${select} `) })).toHaveLength(3);
      expect(nav.getByRole('button', { name: `${select} Research circle` })).toBeTruthy();
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
      expect(dialog.getAllByRole('option')).toHaveLength(3);
    }
  );
  it('keeps multiple group sessions and direct chat on the same profile isolated through running turns', async () => {
    api.listSessions = vi.fn(async () => [
      session('a', 'alpha'),
      session('b', 'beta'),
      { ...session('g', 'alpha'), isGroup: true, title: 'Research circle' },
      { ...session('g2', 'alpha'), participants: ['alpha', 'beta'], title: 'Planning circle' },
    ]);
    await mount();
    choose('Research circle');
    expect(await timeline().findByText('History g')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Select Bot Alpha' }).getAttribute('aria-current')
    ).toBeNull();
    send('Work together');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenLastCalledWith({
        submissionId: expect.any(String),
        sessionId: 'g',
        text: 'Work together',
      })
    );
    choose('Planning circle');
    expect(await timeline().findByText('History g2')).toBeTruthy();
    emit('message.delta', 'g', { text: 'Background group progress' });
    emit('routine.completed', 'g', { text: 'Group routine digest' });
    expect(timeline().queryByText('Group routine digest')).toBeNull();
    choose('Alpha');
    expect(await timeline().findByText('History a')).toBeTruthy();
    expect(timeline().queryByText('Background group progress')).toBeNull();
    choose('Research circle');
    expect(await timeline().findByText('Background group progress')).toBeTruthy();
    expect(timeline().getByRole('article', { name: 'Routine check' }).textContent).toContain(
      'Group routine digest'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(api.interrupt).toHaveBeenCalledWith('g'));
    emit('message.complete', 'g', { text: 'Group complete', status: 'interrupted' });
    send('Continue the group');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenLastCalledWith({
        submissionId: expect.any(String),
        sessionId: 'g',
        text: 'Continue the group',
      })
    );
    expect(api.createSession).not.toHaveBeenCalled();
  });
  it('keeps the assigned object and scoped nebula while reflecting the running turn and reduced motion', async () => {
    await mount();
    const card = screen.getByRole('button', { name: 'Select Bot Alpha' });
    const orb = card.querySelector('[data-bot-orb]')!;
    const palette = orb.getAttribute('data-bot-orb');
    const nebula = screen.getByRole('region', { name: 'Bots' }).querySelector('[data-bot-nebula]')!;
    expect(nebula.getAttribute('data-bot-nebula')).toBe(palette);
    expect(nebula.classList.contains('pointer-events-none')).toBe(true);
    expect(nebula.parentElement).toBe(screen.getByRole('main'));
    expect(nebula.contains(screen.getByRole('heading', { name: 'Alpha' }))).toBe(false);
    expect(orb.querySelector('[data-object-companion] svg')).toBeTruthy();
    expect(orb.getAttribute('data-running')).toBe('false');
    expect(orb.textContent).toBe('');
    const waveform = screen
      .getByRole('textbox', { name: 'Message' })
      .closest('form')!
      .querySelector('.bot-composer-mic')!;
    expect(waveform).toBeTruthy();
    expect(waveform.getAttribute('aria-hidden')).toBeNull();
    expect(waveform.tagName).toBe('BUTTON');
    expect(waveform.hasAttribute('data-running')).toBe(false);
    expect(waveform.getAttribute('data-listening')).toBe('false');
    send('Keep working');
    await waitFor(() => expect(orb.getAttribute('data-running')).toBe('true'));
    expect(waveform.hasAttribute('data-running')).toBe(false);
    expect(waveform.getAttribute('data-listening')).toBe('false');
    const object = orb.querySelector<HTMLElement>('[data-object-companion]')!;
    expect(object.dataset.objectCompanion).toBe(getBotAppearance('alpha').persona);
    expect(object.dataset.pose).toBe('observe');
    expect(object.dataset.animated).toBe('true');
    const style = document.createElement('style');
    style.textContent = readFileSync('src/shared/ui/ObjectCompanion.css', 'utf8');
    document.head.append(style);
    try {
      card.classList.add('reduce-motion');
      expect(getComputedStyle(object.querySelector('.object-companion-pose')!).animation).toBe(
        'none'
      );
    } finally {
      card.classList.remove('reduce-motion');
      style.remove();
    }
    choose('Beta');
    await timeline().findByText('History b');
    expect(orb.getAttribute('data-bot-orb')).toBe(palette);
    await act(async () => emit('message.complete', 'a', { text: 'Finished' }));
    expect(orb.getAttribute('data-running')).toBe('false');
    expect(object.dataset.objectCompanion).toBe(getBotAppearance('alpha').persona);
    expect(object.dataset.pose).not.toBe('observe');
  });
  it.each(['en', 'zh'] as const)(
    'renders dated routine cards throughout a long-running %s timeline',
    async (language) => {
      api.getHistory = vi.fn(async () => [
        ...Array.from({ length: 40 }, (_, index) => ({
          role: 'assistant' as const,
          content: `Earlier response ${index}`,
          rowId: index,
        })),
        {
          role: 'system' as const,
          content: 'Overnight summary',
          rowId: 41,
          timestamp: '2026-11-27T08:00:00Z',
          source: 'scheduled',
        },
        {
          role: 'assistant' as const,
          content: 'Scheduled research',
          rowId: 42,
          timestamp: '2026-11-27T09:00:00Z',
          source: 'scheduled',
        },
      ]);
      render(<BotShell language={language} onSwitchToWorkbench={vi.fn()} />);
      await waitFor(() => expect(timeline().getByText('Overnight summary')).toBeTruthy());
      const label = language === 'zh' ? '定时巡检' : 'Routine check';
      const cards = timeline().getAllByRole('article', { name: label });
      expect(cards).toHaveLength(2);
      expect(cards[0].querySelector('time')?.getAttribute('dateTime')).toBe('2026-11-27T08:00:00Z');
      expect(timeline().getByText('Earlier response 0')).toBeTruthy();
      await act(async () => {
        emit('cron.completed', 'a', { text: 'Fresh cron result' });
        emit('scheduled.completed', 'a', { text: 'Fresh scheduled result' });
        emit('system.message', 'a', { text: 'System digest' });
      });
      expect(timeline().getAllByRole('article', { name: label })).toHaveLength(4);
      const systemLabel = language === 'zh' ? '系统动态' : 'System update';
      expect(timeline().getAllByRole('article', { name: systemLabel })).toHaveLength(1);
      const alpha = screen.getByRole('button', {
        name: `${language === 'zh' ? '选择 Bot' : 'Select Bot'} Alpha`,
      });
      expect(timeline().getByText('System digest')).toBeTruthy();
      expect(alpha.querySelector('.bot-card-preview')).toBeNull();
      expect(api.createSession).not.toHaveBeenCalled();
    }
  );
  it('prioritizes a Chinese display name in the sidebar, title and assistant accessible name', async () => {
    await mount();
    act(() => saveBotAppearance('alpha', { displayName: '研发助手' }));
    expect(screen.getByRole('button', { name: 'Select Bot 研发助手' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '研发助手' })).toBeTruthy();
    const assistant = within(screen.getByRole('log', { name: '研发助手' })).getByRole('article', {
      name: '研发助手',
    });
    expect(assistant.textContent).toBe('History a');
    expect(assistant.querySelector('.bot-message-label')).toBeNull();
    openBotSettings();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', '研发助手');
    expect(screen.getByText('ID · alpha')).toBeTruthy();
    act(() => saveBotAppearance('alpha', { displayName: undefined }));
  });

  it('prioritizes the Chief Chinese display name in the Hero card and conversation', async () => {
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Chief', null), profile('Alpha', 'alpha')],
    }));
    await mount();
    act(() => saveBotAppearance(null, { displayName: '首席伙伴' }));
    choose('首席伙伴');
    expect(document.querySelector('[data-bot-chief] .bot-card-name')?.textContent).toBe('首席伙伴');
    expect(screen.getByRole('heading', { name: '首席伙伴' })).toBeTruthy();
    expect(screen.getByRole('log', { name: '首席伙伴' })).toBeTruthy();
    act(() => saveBotAppearance(null, { displayName: undefined }));
  });

  it('opens separate inbox and settings panels and restores header focus on Escape', async () => {
    const onChanged = vi.fn((_notify: (change: { task: BotTaskRecord }) => void) => () => {});
    Object.assign(window.electronAPI, {
      botTaskLedger: { list: vi.fn(async () => []), onChanged },
    });
    await mount();
    const inbox = screen.getByRole('button', { name: 'Inbox' });
    const toggle = screen.getByRole('button', { name: 'Bot panel' });
    expect(inbox.querySelector('[data-bot-task-badge]')).toBeNull();
    fireEvent.click(toggle);
    let drawer = screen.getByRole('complementary', { name: 'Activity' });
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Settings' }));
    drawer = screen.getByRole('complementary', { name: 'Bot settings' });
    expect(within(drawer).getAllByRole('tab')).toHaveLength(2);
    expect(within(drawer).getByRole('textbox', { name: 'Name' })).toBeTruthy();
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Activity' }));
    drawer = screen.getByRole('complementary', { name: 'Activity' });
    expect(within(drawer).getByText('No recent activity')).toBeTruthy();
    expect(within(drawer).getAllByRole('tab')).toHaveLength(2);
    expect(drawer.querySelector('input, select, textarea')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Alpha' })).toBeTruthy();
    act(() => {
      for (const [notify] of onChanged.mock.calls) notify({ task: ledgerTask({ botId: 'alpha' }) });
    });
    // Two unified segments plus the four supervision filters.
    expect(within(drawer).getAllByRole('tab')).toHaveLength(6);
    fireEvent.keyDown(drawer, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });
  it('claims the persisted thread before reading history or submitting a prompt', async () => {
    const owned = new Set<string>();
    api.activateSession = vi.fn(async (id) => {
      owned.add(id);
    });
    api.getHistory = vi.fn(async (id) => {
      if (!owned.has(id)) throw new Error(`Renderer 1 does not own Hermes session ${id}`);
      return [{ role: 'assistant', content: `Owned history ${id}` }];
    });
    api.submitPrompt = vi.fn(async ({ sessionId }) => {
      if (!owned.has(sessionId)) throw new Error('Prompt session is not owned');
      return { accepted: true };
    });
    await mount();
    expect(timeline().getByText('Owned history a')).toBeTruthy();
    send('Resume this conversation');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringMatching(/^Resume this conversation\n\n<oria-bot-delegation-context>/),
      })
    );
    expect(api.createSession).not.toHaveBeenCalled();
  });
  it('keeps history and prompts blocked until the persisted session claim finishes', async () => {
    const claim = deferred<void>();
    api.activateSession = vi.fn(() => claim.promise);
    const { result } = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(result.current.activeSessionId).toBe('a'));
    expect(result.current.thread.loading).toBe(true);
    expect(api.getHistory).not.toHaveBeenCalled();
    let sent!: boolean;
    await act(async () => {
      sent = await result.current.sendPrompt('Wait for ownership');
    });
    expect(sent).toBe(false);
    expect(api.submitPrompt).not.toHaveBeenCalled();
    await act(async () => claim.resolve());
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(result.current.thread.messages[0]?.text).toBe('History a');
  });
  it('keeps delayed claims bound to their own Bot when selection changes', async () => {
    const claim = deferred<void>();
    api.activateSession = vi.fn((id) => (id === 'a' ? claim.promise : Promise.resolve()));
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('log');
    expect(api.getHistory).not.toHaveBeenCalled();
    choose('Beta');
    expect(await timeline().findByText('History b')).toBeTruthy();
    await act(async () => claim.resolve());
    expect(screen.getByRole('heading', { name: 'Beta' })).toBeTruthy();
    expect(timeline().queryByText('History a')).toBeNull();
    choose('Alpha');
    expect(await timeline().findByText('History a')).toBeTruthy();
    expect(api.activateSession).toHaveBeenCalledTimes(2);
  });
  it('retries a rejected session claim without fetching unowned history', async () => {
    api.activateSession = vi
      .fn()
      .mockRejectedValueOnce(new Error('Session could not be resumed'))
      .mockResolvedValue(undefined);
    await mount();
    expect(timeline().getByText('Session could not be resumed')).toBeTruthy();
    expect(api.getHistory).not.toHaveBeenCalled();
    const input = screen.getByRole('textbox', { name: 'Message' });
    expect(input).toHaveProperty('disabled', false);
    fireEvent.change(input, { target: { value: 'Keep this draft' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    fireEvent.click(timeline().getByRole('button', { name: 'Retry' }));
    expect(await timeline().findByText('History a')).toBeTruthy();
    expect(input).toHaveProperty('value', 'Keep this draft');
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false);
  });
  it('keeps the original conversation available to retry an admission conflict', async () => {
    api.activateSession = vi
      .fn()
      .mockRejectedValueOnce(new Error('OriaCoreJsonRpcError: admission_conflict'))
      .mockResolvedValue(undefined);
    await mount();
    fireEvent.click(await timeline().findByRole('button', { name: 'Retry' }));
    expect(await timeline().findByText('History a')).toBeTruthy();
    expect(vi.mocked(api.activateSession).mock.calls).toEqual([['a'], ['a']]);
    expect(api.createSession).not.toHaveBeenCalled();
  });
  it.each(['not_found', 'storage_unavailable'])(
    'recovers from cold Chief session refusal %s and sends through a new Bot Chat',
    async (code) => {
      api.getProfileCatalog = vi.fn(async () => ({
        activeProfile: null,
        profiles: [profile('Oria', null)],
      }));
      api.listSessions = vi.fn(async () => [
        { ...session('stale-chief', null), title: 'Bot Chat' },
        session('workbench', null),
      ]);
      api.activateSession = vi
        .fn()
        .mockRejectedValue(
          new Error(
            `Error invoking remote method 'oria-engine:activate-session': OriaCoreJsonRpcError: ${code}`
          )
        );
      render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
      await waitFor(() => expect(api.activateSession).toHaveBeenCalledWith('stale-chief'));
      await waitFor(() =>
        expect(screen.getByRole('textbox', { name: 'Message' })).toHaveProperty('disabled', false)
      );
      expect(
        screen.queryByText(
          /Error invoking remote method|OriaCoreJsonRpcError|\bOriaCore\b|not_found|admission_conflict|storage_unavailable|This conversation is no longer available/
        )
      ).toBeNull();
      expect(api.getHistory).not.toHaveBeenCalled();
      choose('Oria');
      send('Start a fresh conversation');
      await waitFor(() =>
        expect(api.submitPrompt).toHaveBeenCalledWith({
          submissionId: expect.any(String),
          sessionId: 'created',
          text: expect.stringMatching(
            /^Start a fresh conversation\n\n<oria-bot-delegation-context>\n/
          ),
        })
      );
      expect(api.createSession).toHaveBeenCalledWith({
        workspaceKind: 'projectless',
        title: 'Bot Chat',
      });
      expect(api.activateSession).toHaveBeenCalledOnce();
    }
  );
  it('keeps Workbench completion previews off the Chief card', async () => {
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Oria', null)],
    }));
    api.listSessions = vi.fn(async () => [
      { ...session('chief', null), title: 'Bot Chat' },
      session('workbench', null),
      { ...session('project', null), workspaceKind: 'project' },
    ]);
    const { result } = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    await act(async () => {
      emit('message.complete', 'workbench', { text: 'Standalone Workbench result' });
      emit('message.complete', 'project', { text: 'Project result' });
    });
    expect(result.current.selectedBot).toMatchObject({
      subtitle: 'History chief',
      linkedSessionCount: 1,
    });
  });
  it('does not read history after unmount during a delayed session claim', async () => {
    const claim = deferred<void>();
    api.activateSession = vi.fn(() => claim.promise);
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('log');
    view.unmount();
    await act(async () => claim.resolve());
    expect(api.getHistory).not.toHaveBeenCalled();
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });
  it.each(['MacIntel', 'Win32'])(
    'locks the draggable top bar and collapse control to Workbench coordinates on %s',
    async (platform) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      render(
        <>
          <style>{themeTokens}</style>
          <style>{botShellStyles}</style>
        </>
      );
      await mount();
      const sidebar = screen.getByRole('complementary', { name: 'Bots' });
      const topbar = sidebar.querySelector<HTMLElement>('[data-shell-sidebar-topbar]')!;
      expect(topbar).toBeTruthy();
      expect(topbar.classList.contains('draggable')).toBe(true);
      expect(getComputedStyle(topbar).paddingLeft).toBe(platform === 'MacIntel' ? '98px' : '12px');
      expect(getComputedStyle(topbar).paddingRight).toBe('12px');
      expect(getComputedStyle(topbar).height).toBe('52px');
      expect(getComputedStyle(topbar).justifyContent).toBe('flex-end');
      expect(getComputedStyle(topbar).alignItems).toBe('center');
      const toggle = topbar.querySelector<HTMLButtonElement>('[data-bot-sidebar-toggle]')!;
      expect(getComputedStyle(toggle).width).toBe('32px');
      expect(getComputedStyle(toggle).height).toBe('32px');
      expect(getComputedStyle(toggle).borderRadius).toBe('10px');
      expect(toggle.querySelector('svg')?.getAttribute('width')).toBe('16');
      const dock = sidebar.querySelector<HTMLElement>('.shell-bottom-dock')!;
      expect(getComputedStyle(dock).flexDirection).toBe('column');
      expect(getComputedStyle(dock).height).toBe('62px');
      const modes = within(dock).getByRole('group', { name: 'Shell mode' });
      const actions = topbar.querySelector<HTMLElement>('.bot-sidebar-section-actions')!;
      expect(topbar.childElementCount).toBe(1);
      expect(topbar.firstElementChild).toBe(actions);
      expect(actions.lastElementChild).toBe(toggle);
      const identity = within(dock).getByRole('button', { name: 'User · Settings · ⌘,' });
      expect(identity.nextElementSibling).toBe(modes);
      expect(dock.querySelector('.shell-dock-mode-tray')).toBeNull();
      expect(identity.querySelector('svg')).toBeNull();
      // The name is available to assistive technology, with an avatar-only hit target.
      expect(getComputedStyle(identity).width).toBe('44px');
      expect(getComputedStyle(identity).height).toBe('44px');
      expect(getComputedStyle(within(identity).getByText('User')).display).toBe('none');
      expect(getComputedStyle(identity.querySelector('.shell-avatar-image')!).width).toBe('30px');
      const workbench = within(modes).getByRole('button', { name: 'Back to Workbench' });
      const bots = within(modes).getByRole('button', { name: 'Switch to Bots' });
      expect(workbench.getAttribute('aria-pressed')).toBe('false');
      expect(bots.getAttribute('aria-pressed')).toBe('true');
      expect(sidebar.querySelectorAll('[data-shell-mode-toggle]')).toHaveLength(2);
      expect(within(sidebar).queryByRole('heading', { name: 'Bots', level: 1 })).toBeNull();
      const header = document.querySelector<HTMLElement>('.bot-header')!;
      // A ready gateway stays quiet.
      await waitFor(() => expect(header.querySelector('[data-gateway-status-trigger]')).toBeNull());
      const panelToggle = within(header).getByRole('button', { name: 'Bot panel' });
      expect(header.querySelector('.bot-header-actions button')).toBe(panelToggle);
      expect(header.querySelector('[data-gateway-status-trigger]')).toBeNull();
      expect(panelToggle.classList.contains('no-drag')).toBe(true);
      expect(dock.querySelector('[data-gateway-status-trigger]')).toBeNull();
      expect(within(topbar).getAllByRole('button').at(-1)).toBe(toggle);
      expect(toggle.textContent).toBe('');
      expect(toggle.classList.contains('no-drag')).toBe(true);
      const sectionHead = topbar.querySelector<HTMLElement>('.bot-sidebar-section-actions')!;
      const sectionActions = within(sectionHead).getAllByRole('button');
      expect(sectionActions.map((button) => button.getAttribute('aria-label'))).toEqual([
        'Search Bots & groups',
        'Inbox',
        'New Bot / Group',
        'Collapse sidebar',
      ]);
      for (const button of sectionActions.slice(0, -1)) {
        expect(button.classList.contains('bot-section-action-btn')).toBe(true);
        expect(getComputedStyle(button).width).toBe('32px');
        expect(getComputedStyle(button).height).toBe('32px');
        expect(button.querySelector('svg')?.getAttribute('width')).toBe('16');
      }
      fireEvent.click(toggle);
      expect(within(topbar).queryAllByRole('button')).toHaveLength(0);
      expect(within(header).getByRole('button', { name: 'Bot panel' })).toBe(panelToggle);
      expect(topbar.querySelector('[data-gateway-status-trigger]')).toBeNull();
      expect(getComputedStyle(topbar).paddingLeft).toBe('12px');
      expect(getComputedStyle(topbar).justifyContent).toBe('center');
      expect(getComputedStyle(topbar).height).toBe('52px');
      expect(getComputedStyle(sidebar).width).toBe('86px');
      expect(dock.classList.contains('shell-bottom-dock--collapsed')).toBe(true);
      expect(getComputedStyle(dock).flexDirection).toBe('column');
      expect(getComputedStyle(dock).alignItems).toBe('center');
      expect(getComputedStyle(dock).height).toBe('auto');
      expect(within(dock).queryByRole('group')).toBeNull();
      expect(dock.querySelector('.shell-dock-user-name')?.getAttribute('aria-hidden')).toBe('true');
      const expand = within(header).getByRole('button', { name: 'Expand sidebar' });
      const dockButtons = within(dock).getAllByRole('button');
      expect(dockButtons).toHaveLength(4);
      expect(dockButtons.map((button) => button.getAttribute('aria-label'))).toEqual([
        'Inbox',
        'New Bot / Group',
        'Back to Workbench',
        'Settings · ⌘,',
      ]);
      expect(dock.querySelector('[data-gateway-status-trigger]')).toBeNull();
      expect(sidebar.querySelectorAll('[data-gateway-status-trigger]')).toHaveLength(0);
      for (const button of dockButtons.slice(0, 2)) {
        expect(getComputedStyle(button).width).toBe('32px');
        expect(getComputedStyle(button).height).toBe('32px');
      }
      expect(getComputedStyle(dockButtons[2]).width).toBe('36px');
      expect(getComputedStyle(dockButtons[2]).height).toBe('36px');
      const avatarButton = within(dock).getByRole('button', { name: 'Settings · ⌘,' });
      const avatarImage = avatarButton.querySelector('.shell-avatar-image')!;
      expect(getComputedStyle(avatarButton).width).toBe('44px');
      expect(getComputedStyle(avatarButton).height).toBe('44px');
      expect(getComputedStyle(avatarImage).width).toBe('30px');
      expect(getComputedStyle(avatarImage).height).toBe('30px');
      expect(sidebar.querySelectorAll('[data-bot-sidebar-toggle]')).toHaveLength(0);
      expect(header.querySelectorAll('[data-bot-sidebar-toggle]')).toHaveLength(1);
      const create = within(sidebar).getByRole('button', { name: 'New Bot / Group', exact: true });
      const tools = dock.querySelector('[data-bot-collapsed-tools]')!;
      expect(create.closest('.bot-sidebar-create-anchor')?.parentElement).toBe(tools);
      expect(create.closest('.bot-sidebar-create-anchor')?.nextElementSibling).toBe(
        within(dock).getByRole('button', { name: 'Back to Workbench' })
      );
      fireEvent.click(expand);
      expect(getComputedStyle(topbar).paddingLeft).toBe(platform === 'MacIntel' ? '98px' : '12px');
      expect(getComputedStyle(topbar).paddingRight).toBe('12px');
      expect(topbar.querySelector('[data-bot-sidebar-toggle]')).toBeTruthy();
      expect(header.querySelector('.bot-header-actions button')).toBe(panelToggle);
    }
  );

  it('keeps Bots chrome borderless and shares a subtle focus border across composers', () => {
    const workbench = readFileSync('src/index.css', 'utf8');
    expect(
      Array.from(workbench.matchAll(/--border-hairline:\s*([^;]+);/g), (match) => match[1])
    ).toEqual([
      'from var(--oria-border-hairline) h s l / alpha',
      '0 0% 100% / 0.04',
      '0 0% 100% / 0.04',
    ]);
    expect(
      Array.from(workbench.matchAll(/--border-subtle:\s*([^;]+);/g), (match) => match[1])
    ).toEqual(['222.2222 47.3684% 11.1765% / 0.088', '0 0% 100% / 0.068', '0 0% 100% / 0.068']);
    const composerStart = workbench.indexOf('.task-canvas-composer {');
    const composerEnd = workbench.indexOf('.obsidian-composer-identity', composerStart);
    const { container } = render(
      <style>{themeTokens + botShellStyles + workbench.slice(composerStart, composerEnd)}</style>
    );
    const rules = Array.from(container.querySelector('style')!.sheet!.cssRules);
    function styles(selector: string) {
      const rule = rules.find(
        (entry) => (entry as CSSStyleRule).selectorText?.replace(/\s+/g, ' ') === selector
      ) as CSSStyleRule;
      expect(rule, selector).toBeTruthy();
      return rule.style;
    }
    const dark = styles(':root.dark, :root[data-mode="dark"]');
    expect(dark.getPropertyValue('--oria-border-hairline').replace(/\s/g, '')).toBe(
      'rgba(255,255,255,0.04)'
    );
    expect(dark.getPropertyValue('--oria-border-subtle').replace(/\s/g, '')).toBe(
      'rgba(255,255,255,0.068)'
    );
    const light = styles(':root, :root[data-mode="light"]');
    expect(light.getPropertyValue('--oria-border-hairline').replace(/\s/g, '')).toBe(
      'rgba(15,23,42,0.08)'
    );
    expect(light.getPropertyValue('--oria-border-subtle').replace(/\s/g, '')).toBe(
      'rgba(15,23,42,0.13)'
    );
    const composerTokens = rules
      .map((rule) => (rule as CSSStyleRule).style)
      .find((style) => style?.getPropertyValue('--oria-composer-border-focus'))!;
    expect(composerTokens.getPropertyValue('--oria-composer-halo')).toContain(
      '--oria-card-top-sheen'
    );
    expect(composerTokens.getPropertyValue('--oria-composer-border-focus')).toContain(
      'var(--oria-text-primary) 18%'
    );
    expect(light.getPropertyValue('--oria-composer-border').replace(/\s/g, '')).toBe(
      'rgba(15,23,42,0.14)'
    );
    expect(dark.getPropertyValue('--oria-composer-border').replace(/\s/g, '')).toBe(
      'rgba(255,255,255,0.07)'
    );
    expect(botShellStyles).not.toMatch(/--oria-composer-(?:focus-shadow|halo):/);
    for (const selector of ['.bot-composer', '.task-canvas-composer']) {
      expect(styles(selector).getPropertyValue('border')).toContain('--oria-composer-border');
      expect(styles(selector).getPropertyValue('box-shadow')).toContain('--oria-composer-halo');
      const focused = styles(`${selector}:focus-within`);
      expect(focused.getPropertyValue('border-color')).toContain('--oria-composer-border-focus');
      expect(focused.getPropertyValue('box-shadow')).toBe('');
    }
    for (const [selector, property] of [
      ['.bot-rail', 'border-right'],
      ['.bot-header', 'border-bottom'],
    ]) {
      expect(styles(selector).getPropertyValue(property)).toMatch(/^0(?:px)?$/);
    }
    expect(styles('.bot-card').getPropertyValue('border')).toBe('1px solid transparent');
    expect(styles('.bot-drawer').getPropertyValue('border')).toContain('--oria-border-subtle');
    expect(styles('.bot-drawer').getPropertyValue('border-radius')).toBe('16px');
  });

  it('keeps the header on the aurora and centers compact composer controls', async () => {
    render(<style>{botShellStyles}</style>);
    await mount();
    const header = document.querySelector<HTMLElement>('.bot-header')!;
    const background = document.querySelector<HTMLElement>('[data-bot-nebula]')!;
    expect(background.parentElement).toBe(header.parentElement);
    expect(getComputedStyle(header).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    const drawer = within(header).getByRole('button', { name: 'Bot activity' });
    expect(getComputedStyle(drawer).borderTopWidth).toBe('0px');
    expect(getComputedStyle(drawer).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    fireEvent.click(drawer);
    expect(drawer.getAttribute('aria-expanded')).toBe('true');
    expect(getComputedStyle(drawer).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    const input = screen.getByRole('textbox', { name: 'Message' });
    const composer = input.closest('.bot-composer')!;
    expect(getComputedStyle(composer).minHeight).toBe('46px');
    expect(getComputedStyle(input).minHeight).toBe('32px');
    expect(getComputedStyle(composer).borderRadius).toBe('9999px');
    expect(getComputedStyle(composer).maxWidth).toBe('100%');
    // The drawer reserves its own space. Both states share the same reading column.
    const area = input.closest('.bot-composer-area')!;
    const messages = document.querySelector('.bot-messages')!;
    const expectAlignedColumn = () => {
      const column = getComputedStyle(messages).maxWidth;
      const layout = getComputedStyle(area);
      expect(column).toBe('920px');
      expect(layout.paddingLeft).toBe('28px');
      expect(layout.paddingRight).toBe('28px');
      expect(layout.maxWidth).toBe(`${parseFloat(column) + 56}px`);
    };
    expectAlignedColumn();
    fireEvent.click(drawer);
    expect(drawer.getAttribute('aria-expanded')).toBe('false');
    expectAlignedColumn();
    const plus = screen.getByRole('button', { name: 'Attach files' });
    const style = getComputedStyle(plus);
    expect(style.width).toBe(style.height);
    expect(style.padding).toBe('0px');
    expect(style.alignItems).toBe('center');
    expect(style.justifyContent).toBe('center');
    fireEvent.change(input, { target: { value: 'First line\nSecond line' } });
    expect(composer.getAttribute('data-multiline')).toBe('true');
    expect(getComputedStyle(composer).borderRadius).toBe('23px');
    fireEvent.change(input, { target: { value: '' } });
    expect(getComputedStyle(composer).borderRadius).toBe('9999px');
  });

  it.each([
    ['en', '(no content)'],
    ['zh', '（无内容）'],
  ] as const)(
    'cleans internal context only from rendered %s user bubbles',
    async (language, fallback) => {
      const context =
        '<oria-bot-delegation-context>\nprivate route\nsecond line\n</oria-bot-delegation-context>';
      const raw = `  Keep this\n    indentation\n\n${context}\n\n${context}`;
      const rows = [
        Object.freeze({ role: 'user' as const, content: raw, rowId: 1 }),
        Object.freeze({ role: 'user' as const, content: context, rowId: 2 }),
      ];
      Object.freeze(rows);
      api.getHistory = vi.fn(async () => rows);
      render(<BotShell language={language} onSwitchToWorkbench={vi.fn()} />);
      await waitFor(() => expect(document.querySelectorAll('.bot-message--user')).toHaveLength(2));
      const bubbles = [...document.querySelectorAll('.bot-message--user .bot-message-text')];
      expect(bubbles.map((bubble) => bubble.textContent)).toEqual([
        '  Keep this\n    indentation',
        fallback,
      ]);
      expect(screen.getByRole('log').textContent).not.toContain('private route');
      expect(rows[0].content).toBe(raw);
      expect(rows[1].content).toBe(context);
    }
  );

  it('resolves the standalone sidebar fallback and the themed shell, composer and drawer surfaces', async () => {
    const sheet = render(<style>{botShellStyles}</style>);
    await mount();
    const shell = document.querySelector<HTMLElement>('.bot-shell')!;
    const sidebar = screen.getByRole('complementary', { name: 'Bots' });
    expect(getComputedStyle(shell).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(getComputedStyle(sidebar).backgroundColor).toBe('rgba(12, 16, 23, 0.72)');

    sheet.rerender(
      <>
        <style>{themeTokens}</style>
        <style>{botShellStyles}</style>
      </>
    );
    expect(getComputedStyle(shell).backgroundColor).toBe('rgb(236, 238, 241)');
    expect(getComputedStyle(sidebar).backgroundColor).toBe('rgb(236, 238, 241)');
    expect(getComputedStyle(shell).fontFamily).toBe(
      'Inter, -apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif'
    );
    expect(botShellRule(sidebar, '.bot-rail').getPropertyValue('background')).toBe(
      'var(--oria-surface-sidebar, rgba(12, 16, 23, 0.72))'
    );
    expect(getComputedStyle(document.querySelector('.bot-canvas')!).backgroundColor).toBe(
      'rgba(0, 0, 0, 0)'
    );
    expect(getComputedStyle(document.querySelector('.bot-body')!).backgroundColor).toBe(
      'rgb(245, 246, 247)'
    );
    expect(getComputedStyle(document.querySelector('.bot-header')!).backgroundColor).toBe(
      'rgba(0, 0, 0, 0)'
    );
    const expectActiveTokens = () => {
      const active = screen.getByRole('button', { name: 'Select Bot Alpha' });
      const style = getComputedStyle(active);
      expect(
        botShellRule(active, '.bot-card[aria-current="true"]').getPropertyValue('background')
      ).toBe('var(--bot-current-row-bg)');
      expect(style.borderTopWidth).toBe('0px');
      expect(style.boxShadow).toBe('none');
    };
    expectActiveTokens();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expectActiveTokens();
    const composer = screen.getByRole('textbox', { name: 'Message' }).closest('.bot-composer')!;
    const composerStyle = getComputedStyle(composer);
    expect(botShellRule(composer, '.bot-composer').getPropertyValue('background')).toBe(
      'var(--oria-surface-composer)'
    );
    expect(composerStyle.borderRadius).toBe('9999px');
    expect(botShellRule(composer, '.bot-composer').boxShadow).toMatch(
      /^var\(\s*--oria-composer-halo,/
    );
    expect(composerStyle.boxShadow).toBe(
      'rgba(255, 255, 255, 0.82) 0px 1px inset, rgba(0, 0, 0, 0.06) 0px 2px 8px'
    );
    for (const name of ['Start hands-free voice', 'Start dictation']) {
      expect(getComputedStyle(screen.getByRole('button', { name })).height).toBe('32px');
    }
    openBotSettings();
    const drawer = document.querySelector('.bot-drawer')!;
    const drawerStyle = getComputedStyle(drawer);
    expect(botShellRule(drawer, '.bot-drawer').getPropertyValue('background')).toBe(
      'color-mix(in srgb, var(--oria-surface-canvas) 62%, var(--oria-surface-floating) 38%)'
    );
    expect(drawerStyle.backdropFilter).toBe('blur(22px) saturate(1.5)');
  });

  it.each(['light', 'default'])(
    'uses Orbital Obsidian surfaces and transparent partner portraits in %s mode',
    async (mode) => {
      const root = document.documentElement;
      const previousMode = root.getAttribute('data-mode');
      const previousClass = root.className;
      root.classList.remove('dark');
      if (mode === 'default') root.removeAttribute('data-mode');
      else root.setAttribute('data-mode', mode);
      try {
        render(
          <>
            <style>{themeTokens}</style>
            <style>{botShellStyles}</style>
          </>
        );
        await mount();
        const shell = getComputedStyle(document.querySelector('.bot-shell')!);
        const palette = getComputedStyle(root);
        expect(shell.colorScheme).toBe('light');
        expect(palette.getPropertyValue('--oria-border-hairline').replace(/\s/g, '')).toBe(
          'rgba(15,23,42,0.08)'
        );
        expect(shell.getPropertyValue('--oria-border-subtle').replace(/\s/g, '')).toBe(
          'rgba(15,23,42,0.13)'
        );
        expect(shell.getPropertyValue('--oria-composer-halo')).not.toContain('15, 118, 110');
        expect(palette.getPropertyValue('--oria-surface-canvas')).toBe(
          'light-dark(#f5f6f7, #0e1013)'
        );
        expect(shell.getPropertyValue('--oria-text-primary-bot')).toBe(
          'light-dark(#1a1d24, #e1e5ec)'
        );
        expect(shell.getPropertyValue('--oria-surface-card-bot')).toBe(
          'light-dark(#fafbfb, #181b20)'
        );
        expect(palette.getPropertyValue('--oria-surface-card')).toBe(
          'light-dark(#fafbfb, #181b20)'
        );
        fireEvent.keyDown(window, { key: 'k', metaKey: true });
        expect(
          botShellRule(document.querySelector('.bot-search')!, '.bot-search').getPropertyValue(
            'background'
          )
        ).toMatch(/var\(\s*--oria-/);
        const currentCard = screen.getByRole('button', { name: 'Select Bot Alpha' });
        expect(getComputedStyle(currentCard).backgroundColor).toBe(
          'color(srgb 0.861961 0.871765 0.887451)'
        );
        const idleCard = screen.getByRole('button', { name: 'Select Bot Beta' });
        expect(getComputedStyle(idleCard).backgroundColor).toBe('rgba(0, 0, 0, 0)');
        const chief = document.querySelector<HTMLElement>('.bot-card--hero .bot-orb')!;
        const portrait = chief.querySelector('[data-object-companion]')!;
        expect(getComputedStyle(portrait).backgroundColor).toBe(
          'color(srgb 0.290196 0.317647 0.368627 / 0.07)'
        );
        expect(chief.style.opacity).toBe('');
        expect(portrait.querySelector('svg .body')).toBeTruthy();
        const partner = document.querySelector('.bot-card--compact [data-object-companion]')!;
        expect(getComputedStyle(partner).backgroundColor).toBe('rgba(0, 0, 0, 0)');
        fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
        fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
        fireEvent.focus(screen.getByRole('button', { name: 'Select Bot Alpha' }));
        expect(
          botShellRule(screen.getByRole('tooltip'), '.bot-bio-card').getPropertyValue('background')
        ).toContain('--oria-surface-floating-bot');
        openBotSettings();
        expect(
          botShellRule(document.querySelector('.bot-drawer')!, '.bot-drawer').getPropertyValue(
            'background'
          )
        ).toContain('--oria-surface-floating');
      } finally {
        if (previousMode === null) root.removeAttribute('data-mode');
        else root.setAttribute('data-mode', previousMode);
        root.className = previousClass;
      }
    }
  );

  it('matches system Light Mode to explicit Light Mode and respects reduced motion', () => {
    const { container } = render(<style>{botShellStyles}</style>);
    const rules = Array.from(container.querySelector('style')!.sheet!.cssRules);
    const explicit = rules.find(
      (rule) =>
        'selectorText' in rule &&
        String(rule.selectorText).endsWith('.bot-shell') &&
        String(rule.selectorText).includes(':root[data-mode="light"]')
    ) as CSSStyleRule;
    const media = rules.find(
      (rule) => 'conditionText' in rule && rule.conditionText === '(prefers-color-scheme: light)'
    ) as CSSMediaRule;
    const automatic = Array.from(media.cssRules).find(
      (rule) => 'selectorText' in rule && rule.selectorText === ':root[data-mode="auto"] .bot-shell'
    ) as CSSStyleRule;
    expect(automatic.style.cssText).toBe(explicit.style.cssText);
    const reducedMotion = rules.find(
      (rule) => 'conditionText' in rule && rule.conditionText === '(prefers-reduced-motion: reduce)'
    ) as CSSMediaRule;
    const liveDotRule = Array.from(reducedMotion.cssRules).find(
      (rule) => 'selectorText' in rule && String(rule.selectorText).includes('.bot-live-strip-text')
    ) as CSSStyleRule;
    expect(liveDotRule.style.getPropertyValue('animation')).toBe('none');
  });

  it('renders the chief paper boat at every avatar size', () => {
    const { container } = render(
      <>
        {(['mini', 'list', 'header', 'message', 'hero'] as const).map((size) => (
          <BotOrb key={size} slug={null} size={size} language="en" />
        ))}
      </>
    );
    const portraits = container.querySelectorAll('[data-bot-orb] > [data-object-companion]');
    expect(portraits).toHaveLength(5);
    for (const portrait of portraits) {
      expect(portrait.getAttribute('data-object-companion')).toBe('paper-boat');
      expect(portrait.querySelector('svg .gaze')).toBeTruthy();
    }
  });

  it('keeps the conversation header at 52px with compact identity and actions', async () => {
    render(<style>{botShellStyles}</style>);
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} onInspectInWorkbench={vi.fn()} />);
    const title = await screen.findByRole('heading', { name: 'Alpha' });
    const header = title.closest('header')!;
    const style = getComputedStyle(header);
    expect(style.height).toBe('52px');
    expect(style.minHeight).toBe('52px');
    expect(style.boxSizing).toBe('border-box');
    expect(style.flexShrink).toBe('0');
    expect(style.padding).toBe('0px 28px');
    const orb = header.querySelector('.bot-orb--header')!;
    expect(getComputedStyle(orb).width).toBe('26px');
    expect(getComputedStyle(orb).height).toBe('26px');
    expect(getComputedStyle(orb).transform).toBe('none');
    expect(style.display).toBe('grid');
    expect(style.gridTemplateColumns).toBe(
      'minmax(104px, 1fr) minmax(0px, 2fr) minmax(104px, 1fr)'
    );
    const identity = within(header).getByRole('button', { name: 'Bot activity' });
    expect(getComputedStyle(identity).gridColumn).toBe('2');
    expect(getComputedStyle(identity).justifySelf).toBe('center');
    expect(identity.contains(title)).toBe(true);
    expect(header.querySelector('.bot-subtitle')).toBeNull();
    expect(header.querySelector('.lucide-settings')).toBeNull();
    await waitFor(() => expect(header.querySelector('[data-gateway-status-trigger]')).toBeNull());
    const actions = header.querySelectorAll<HTMLButtonElement>(
      '.bot-header-actions .bot-icon-button'
    );
    expect(actions).toHaveLength(2);
    expect(actions[0].getAttribute('data-bot-topbar-inspect')).toBe('true');
    expect(actions[1].hasAttribute('data-bot-drawer-toggle')).toBe(true);
    expect(header.querySelector('[data-gateway-status-trigger]')).toBeNull();
    for (const button of actions) {
      expect(getComputedStyle(button).width).toBe('32px');
      expect(getComputedStyle(button).height).toBe('32px');
      expect(button.querySelector('svg')?.getAttribute('width')).toBe('16');
    }
  });

  it('uses the shared typography scale for sidebar, header, prose and micro text', async () => {
    api.listSessions = vi.fn(async () => [
      session('a', 'alpha'),
      session('b', 'beta'),
      { ...session('g', 'alpha'), title: 'Research circle', conversationKind: 'group' },
    ]);
    api.getHistory = vi.fn(async () => [
      { role: 'assistant', content: 'History a', timestamp: '2026-11-30T09:00:00Z' },
    ]);
    render(
      <>
        <style>{themeTokens}</style>
        <style>{botShellStyles}</style>
      </>
    );
    await mount();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    for (const [selector, size] of [
      ['.bot-card-title', '13px'],
      ['.bot-search input', '13px'],
      ['.bot-header-title', '15px'],
      ['.bot-message-text', '14px'],
      ['.bot-turn-time', '11px'],
    ]) {
      expect(getComputedStyle(document.querySelector(selector)!).fontSize, selector).toBe(size);
    }
    expect(getComputedStyle(document.querySelector('.bot-message-text')!).lineHeight).toBe('22px');
    for (const selector of ['.bot-turn-time']) {
      expect(getComputedStyle(document.querySelector(selector)!).lineHeight).toBe('15px');
    }
  });
  it('loads and switches the exact Bot thread and filters modal search results', async () => {
    await mount();
    expect(timeline().getByText('History a')).toBeTruthy();
    choose('Beta');
    expect(await timeline().findByText('History b')).toBeTruthy();
    expect(timeline().queryByText('History a')).toBeNull();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'beta' } });
    const dialog = within(screen.getByRole('dialog', { name: 'Search Bots & groups' }));
    expect(dialog.queryByRole('option', { name: /Alpha/ })).toBeNull();
    expect(dialog.getByRole('option', { name: /Beta/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Select Bot Alpha' })).toBeTruthy();
  });
  it('sends to the existing thread, streams only matching events, and stops through Hermes interrupt', async () => {
    await mount();
    send('Hello');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringMatching(/^Hello\n\n<oria-bot-delegation-context>/),
      })
    );
    emit('message.delta', 'b', { text: 'Wrong Bot' });
    expect(timeline().queryByText('Wrong Bot')).toBeNull();
    emit('message.delta', 'a', { text: 'A streamed ' });
    emit('message.delta', 'a', { text: 'answer' });
    expect(timeline().getByText('A streamed answer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(api.interrupt).toHaveBeenCalledWith('a'));
    const history = deferred<Awaited<ReturnType<BotOriaCoreApi['getHistory']>>>();
    api.getHistory = vi.fn(() => history.promise);
    await act(async () =>
      emit('message.complete', 'a', { text: 'A streamed answer', status: 'interrupted' })
    );
    expect(timeline().getAllByText('A streamed answer')).toHaveLength(1);
    expect(api.getHistory).toHaveBeenCalledWith('a');
    await act(async () =>
      history.resolve([
        { role: 'assistant', content: 'History a', rowId: 1 },
        { role: 'user', content: 'Hello', rowId: 2 },
        { role: 'assistant', content: 'A streamed answer', rowId: 3 },
      ])
    );
    expect(timeline().getAllByText('A streamed answer')).toHaveLength(1);
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.createSession).not.toHaveBeenCalled();
  });
  it('retains a background Bot stream across selection changes', async () => {
    await mount();
    send('Keep going');
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalled());
    choose('Beta');
    await timeline().findByText('History b');
    emit('message.delta', 'a', { text: 'Background reply' });
    choose('Alpha');
    expect(await timeline().findByText('Background reply')).toBeTruthy();
  });
  it('creates a canonical profile then lazily creates one projectless conversation on first send', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group', exact: true }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Bot' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Display name (optional)' }), {
      target: { value: 'Gamma' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Bot' }));
    await screen.findByRole('heading', { name: 'Gamma' });
    // Identity can render before the create dialog finishes its async close.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create Bot' })).toBeNull());
    expect(api.createProfile).toHaveBeenCalledWith({
      name: 'gamma',
      cloneSource: { kind: 'none' },
    });
    expect(api.createSession).not.toHaveBeenCalled();
    send('Start');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'created',
        text: expect.stringMatching(/^Start\n\n<oria-bot-delegation-context>/),
      })
    );
    expect(api.createSession).toHaveBeenCalledWith({
      workspaceKind: 'projectless',
      title: 'Bot Chat',
      profile: 'gamma',
    });
  });
  it('opens the settings tab from Activity and closes the drawer from the panel toggle', async () => {
    await mount();
    openBotSettings();
    const toggle = screen.getByRole('button', { name: 'Bot panel' });
    const drawer = screen.getByRole('complementary', { name: 'Bot settings' });
    expect(within(drawer).getAllByRole('tab')).toHaveLength(2);
    expect(
      within(drawer).getByRole('tab', { name: 'Settings' }).getAttribute('aria-selected')
    ).toBe('true');
    expect(within(drawer).getByText('ID · alpha')).toBeTruthy();
    expect(within(drawer).getByRole('textbox', { name: 'Name' })).toHaveProperty('value', '');
    fireEvent.click(toggle);
    expect(screen.queryByRole('complementary', { name: 'Bot settings' })).toBeNull();
  });
  it('keeps the Activity drawer and its recent activity mounted when the panel toggle closes it', async () => {
    await mount();
    const toggle = screen.getByRole('button', { name: 'Bot panel' });
    fireEvent.click(toggle);
    const drawer = screen.getByRole('complementary', { name: 'Activity' });
    const activity = within(drawer).getByRole('region', { name: 'Recent activity' });

    fireEvent.click(toggle);
    expect(drawer.isConnected).toBe(true);
    expect(drawer.hidden).toBe(true);
    expect(getComputedStyle(drawer).display).toBe('none');
    expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByRole('complementary', { name: 'Activity' })).toBe(drawer);
    expect(within(drawer).getByRole('region', { name: 'Recent activity' })).toBe(activity);
  });
  it.each(['active', 'inbox', 'approval', 'acknowledged'] as const)(
    'badges the inbox for %s tasks while keeping the settings gear independent',
    async (attention) => {
      const delivery: BotTaskRecord['delivery'] = {
        summary: 'Alpha task completed',
        artifacts: [],
        pendingApprovals: [],
        durationMs: 1000,
        tokenUsage: { input: 0, output: 0, total: 0 },
        deliveredAt: 2,
        acknowledgedAt: attention === 'acknowledged' ? 3 : null,
      };
      const task = ledgerTask(
        attention === 'inbox' || attention === 'acknowledged'
          ? { status: 'completed', delivery }
          : attention === 'approval'
            ? {
                status: 'awaiting_approval',
                approvals: [
                  {
                    id: 'approval-1',
                    kind: 'command',
                    summary: 'Approve Alpha task',
                    risk: 'normal',
                    requestedAt: 2,
                  },
                ],
              }
            : {}
      );
      Object.assign(window.electronAPI, {
        botTaskLedger: { list: vi.fn(async () => [task]), onChanged: vi.fn(() => vi.fn()) },
      });
      await mount();
      const inbox = screen.getByRole('button', { name: 'Inbox' });
      await waitFor(() =>
        expect(inbox.querySelector('[data-bot-task-badge]')?.textContent ?? null).toBe(
          attention === 'acknowledged' ? null : '1'
        )
      );
      openBotSettings();
      expect(screen.getByRole('complementary', { name: 'Bot settings' })).toBeTruthy();
      fireEvent.click(inbox);
      const modal = screen.getByRole('dialog', { name: 'Task inbox' });
      expect(within(modal).queryByRole('tab', { name: 'Settings' })).toBeNull();
      expect(within(modal).queryByRole('button', { name: /新建长线/ })).toBeNull();
      fireEvent.click(inbox);
      expect(screen.queryByRole('dialog', { name: 'Task inbox' })).toBeNull();
    }
  );
  it('jumps from the global inbox modal to the owning Bot and auto-closes', async () => {
    Object.assign(window.electronAPI, {
      botTaskLedger: {
        list: vi.fn(async () => [ledgerTask({ botId: 'beta', title: 'Beta background task' })]),
        onChanged: vi.fn(() => vi.fn()),
      },
    });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }));
    const modal = await screen.findByRole('dialog', { name: 'Task inbox' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Beta background task' }));
    expect(screen.queryByRole('dialog', { name: 'Task inbox' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Beta' })).toBeTruthy();
    expect(await timeline().findByText('History b')).toBeTruthy();
  });
  it('renders bilingual empty state and offers the workbench callback', async () => {
    render(<style>{botShellStyles}</style>);
    api.getProfileCatalog = vi.fn(async () => ({ activeProfile: null, profiles: [] }));
    api.listProfiles = vi.fn(async () => []);
    api.listSessions = vi.fn(async () => []);
    const switchMode = vi.fn();
    render(<BotShell language="zh" onSwitchToWorkbench={switchMode} />);
    expect(await screen.findByText('创建你的第一个 Bot')).toBeTruthy();
    const main = screen.getByRole('main');
    const empty = main.querySelector<HTMLElement>('.bot-body.bot-empty')!;
    expect(main.querySelector('[data-bot-nebula]')?.parentElement).toBe(main);
    expect(botShellRule(main, '.bot-conversation').getPropertyValue('background')).toContain(
      '--oria-surface-sidebar'
    );
    expect(getComputedStyle(empty).minHeight).toBe('0px');
    await waitFor(() =>
      expect(main.querySelector('header [data-gateway-status-trigger]')).toBeNull()
    );
    fireEvent.click(screen.getByRole('button', { name: '切换到伙伴' }));
    expect(switchMode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '切换到工作台' }));
    expect(switchMode).toHaveBeenCalledOnce();
  });
  it('surfaces load and send errors with retryable controls', async () => {
    render(<style>{botShellStyles}</style>);
    api.listProfiles = vi
      .fn()
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue(['alpha', 'beta']);
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Could not reach the assistant. Check your connection and try again.'
    );
    const error = screen.getByRole('alert').parentElement!;
    expect(error.closest('[data-bot-nebula]')).toBeNull();
    expect(botShellRule(error, '.bot-global-error').getPropertyValue('background')).toContain(
      '--oria-surface-sidebar'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('log');
    await timeline().findByText('History a');
    api.submitPrompt = vi.fn(async () => {
      throw new Error('Send failed');
    });
    send('Retry me');
    expect(await screen.findByText('Send failed')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      'Retry me'
    );
  });
  it('stacks a global error above the conversation while keeping its info drawer anchored', async () => {
    render(<style>{botShellStyles}</style>);
    api.listSessions = vi.fn(async () => []);
    api.createSession = vi.fn(async () => {
      throw new Error('Session creation failed');
    });
    await mount();
    openBotSettings();
    send('Please retry');
    const banner = (await screen.findByText('The assistant could not update. Please try again.'))
      .parentElement!;
    const main = screen.getByRole('main');
    const canvas = main.parentElement!;
    const drawer = screen.getByRole('complementary', { name: 'Bot settings' });
    expect(banner.parentElement).toBe(canvas);
    expect(banner.nextElementSibling).toBe(main);
    expect(getComputedStyle(canvas).display).toBe('flex');
    expect(getComputedStyle(canvas).flexDirection).toBe('column');
    expect(getComputedStyle(banner).flexShrink).toBe('0');
    expect(getComputedStyle(main).minHeight).toBe('0px');
    expect(drawer.closest('.bot-conversation')).toBe(main);
    expect(getComputedStyle(drawer).position).toBe('absolute');
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveProperty(
      'value',
      'Please retry'
    );
  });
  it('gracefully handles missing optional APIs and unavailable profile creation', async () => {
    delete api.createProfile;
    await mount();
    expect(
      (screen.getByRole('button', { name: 'New Bot / Group', exact: true }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    openBotSettings();
    const drawer = within(screen.getByRole('complementary', { name: 'Bot settings' }));
    expect(drawer.getByRole('textbox', { name: 'Name' })).toBeTruthy();
    expect(drawer.getByRole('combobox', { name: 'Execution Engine' })).toHaveProperty(
      'value',
      'oriaCore'
    );
    expect(drawer.queryByRole('textbox', { name: 'Persona' })).toBeNull();
    send('Still available without profile editing');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringMatching(
          /^Still available without profile editing\n\n<oria-bot-delegation-context>/
        ),
      })
    );
  });
  it('ignores stale history and cleans up the event subscription on unmount', async () => {
    const old = deferred<Awaited<ReturnType<BotOriaCoreApi['getHistory']>>>();
    api.getHistory = vi.fn((id) =>
      id === 'a' ? old.promise : Promise.resolve([{ role: 'assistant', content: 'Beta current' }])
    );
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('button', { name: /Select Bot Beta/ });
    choose('Beta');
    await timeline().findByText('Beta current');
    await act(async () => old.resolve([{ role: 'assistant', content: 'Stale Alpha' }]));
    expect(timeline().queryByText('Stale Alpha')).toBeNull();
    view.unmount();
    expect(listeners.size).toBe(0);
  });
  it('does not redirect or submit into another Bot after delayed session creation', async () => {
    api.listSessions = vi.fn(async () => [session('b', 'beta')]);
    const pending = deferred<Awaited<ReturnType<BotOriaCoreApi['createSession']>>>();
    api.createSession = vi.fn(() => pending.promise);
    await mount();
    choose('Alpha');
    send('For Alpha');
    choose('Beta');
    await timeline().findByText('History b');
    await act(async () =>
      pending.resolve({
        sessionId: 'new-a',
        storedSessionId: 'new-a',
        profile: 'alpha',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
      })
    );
    expect(screen.getByRole('heading', { name: 'Beta' })).toBeTruthy();
    expect(api.submitPrompt).toHaveBeenCalledWith({
      submissionId: expect.any(String),
      sessionId: 'new-a',
      text: expect.stringMatching(/^For Alpha\n\n<oria-bot-delegation-context>/),
    });
  });
  it('keeps historic messages when live output arrives during history loading', async () => {
    const history = deferred<Awaited<ReturnType<BotOriaCoreApi['getHistory']>>>();
    api.getHistory = vi.fn(() => history.promise);
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('log');
    emit('message.delta', 'a', { text: 'Live reply' });
    await act(async () =>
      history.resolve([{ role: 'user', content: 'Earlier request', rowId: 1 }])
    );
    expect(timeline().getByText('Earlier request')).toBeTruthy();
    expect(timeline().getByText('Live reply')).toBeTruthy();
  });
  it('keeps the last routine snapshot visible while a remounted shell revalidates it', async () => {
    type CronJobs = Awaited<ReturnType<NonNullable<BotOriaCoreApi['listHubCronJobs']>>>;
    const jobs = (name: string) => [{ id: 'r', name }] as CronJobs;
    const listHubCronJobs = vi.fn(async ({ profile: id }: { profile: string | null }) =>
      id === 'alpha' ? jobs('Cached digest') : []
    );
    api.listHubCronJobs = listHubCronJobs;
    const first = renderHook(() => useBotShell('en', 'tasks'));
    await waitFor(() =>
      expect(first.result.current.info.routines?.[0]?.name).toBe('Cached digest')
    );
    first.unmount();

    const nextJobs = deferred<CronJobs>();
    listHubCronJobs.mockImplementation(({ profile: id }) =>
      id === 'alpha' ? nextJobs.promise : Promise.resolve([])
    );
    const second = renderHook(() => useBotShell('en', 'tasks'));
    await waitFor(() => expect(second.result.current.selectedProfile).toBe('alpha'));
    expect(second.result.current.info.loading).toBe(false);
    expect(second.result.current.info.routines?.[0]?.name).toBe('Cached digest');

    await act(async () => nextJobs.resolve(jobs('Updated digest')));
    expect(second.result.current.info.routines?.[0]?.name).toBe('Updated digest');
  });
  it('keeps background routine counts off idle Bot rows', async () => {
    api.listHubCronJobs = vi.fn(async ({ profile: id }) =>
      id === 'beta'
        ? [
            { id: 'r', name: 'Digest' } as Awaited<
              ReturnType<NonNullable<BotOriaCoreApi['listHubCronJobs']>>
            >[number],
          ]
        : []
    );
    await mount();
    const beta = screen.getByRole('button', { name: /Select Bot Beta/ });
    await waitFor(() => expect(api.listHubCronJobs).toHaveBeenCalledWith({ profile: 'beta' }));
    expect(within(beta).queryByLabelText('Routines: 1')).toBeNull();
    expect(beta.querySelector('.bot-card-online')).toBeNull();
  });
  it('retries failed history before allowing a new prompt', async () => {
    api.getHistory = vi
      .fn()
      .mockRejectedValueOnce(new Error('History unavailable'))
      .mockResolvedValue([{ role: 'assistant', content: 'Restored history' }]);
    await mount();
    expect(timeline().getByText('History unavailable')).toBeTruthy();
    const input = screen.getByRole('textbox', { name: 'Message' });
    expect(input).toHaveProperty('disabled', false);
    fireEvent.change(input, { target: { value: 'Keep this draft' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    fireEvent.click(timeline().getByRole('button', { name: 'Retry' }));
    expect(await timeline().findByText('Restored history')).toBeTruthy();
    expect(input).toHaveProperty('value', 'Keep this draft');
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false);
  });
  it('surfaces rejected stop requests while preserving the live turn', async () => {
    api.interrupt = vi.fn(async () => ({
      accepted: false,
      status: 'rejected',
      reason: 'Turn cannot stop yet',
    }));
    await mount();
    send('Continue');
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(await timeline().findByText('Turn cannot stop yet')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });
  it('keeps the centered creation modal after a native profile error', async () => {
    vi.mocked(api.createProfile!).mockRejectedValueOnce(new Error('Name already exists'));
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group', exact: true }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Bot' }));
    const modal = within(screen.getByRole('dialog', { name: 'Create Bot' }));
    const displayName = modal.getByRole('textbox', { name: 'Display name (optional)' });
    const id = modal.getByRole('textbox', { name: 'Bot ID' });
    fireEvent.change(displayName, { target: { value: 'Gamma' } });
    fireEvent.change(id, { target: { value: 'alpha' } });
    fireEvent.click(modal.getByRole('button', { name: 'Create Bot' }));
    expect(await modal.findByRole('alert')).toHaveProperty(
      'textContent',
      'This Bot ID is already in use. Choose a different name or ID.'
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(displayName).toHaveProperty('value', 'Gamma');
    expect(id).toHaveProperty('value', 'alpha');

    fireEvent.change(id, { target: { value: 'gamma' } });
    expect(modal.queryByRole('alert')).toBeNull();
    fireEvent.click(modal.getByRole('button', { name: 'Create Bot' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create Bot' })).toBeNull());
    expect(api.createProfile).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'gamma' }));
    expect(api.createProfile).toHaveBeenCalledTimes(2);
  });
  it('localizes native profile conflicts and hides internal details on subsequent failures', async () => {
    const createProfile = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "Error invoking remote method 'oria-engine:create-profile': OriaCoreJsonRpcError: " +
            "A profile named 'alpha' already exists. Switch to it with `oria-core profile use alpha`."
        )
      )
      .mockRejectedValueOnce(new Error('EIO: write failed at /private/profiles/alpha/.env'));
    Object.assign(window.electronAPI, { oriaCoreRuntime: { createProfile } });
    render(<BotShell language="zh" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('button', { name: /选择 Bot Alpha/ });
    fireEvent.click(screen.getByRole('button', { name: '新建 Bot / 群聊' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '新建 Bot' }));
    const modal = within(screen.getByRole('dialog', { name: '创建 Bot' }));
    fireEvent.change(modal.getByRole('textbox', { name: 'Bot ID' }), {
      target: { value: 'alpha' },
    });
    fireEvent.click(modal.getByRole('button', { name: '创建 Bot' }));
    expect(await modal.findByRole('alert')).toHaveProperty(
      'textContent',
      '此 Bot ID 已被使用，请更换名称或 ID。'
    );
    fireEvent.change(modal.getByRole('textbox', { name: 'Bot ID' }), {
      target: { value: 'gamma' },
    });
    fireEvent.click(modal.getByRole('button', { name: '创建 Bot' }));
    expect(await modal.findByRole('alert')).toHaveProperty(
      'textContent',
      '操作失败，请重试或运行诊断。'
    );
    expect(createProfile).toHaveBeenCalledTimes(2);
    expect(api.createProfile).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/oria-engine:|oria-core profile|\.env/);
  });
  it('keeps a native profile conflict on the in-chat Bot draft without a global error', async () => {
    api.listModelOptions = vi.fn(async () => ({
      profile: null,
      current: null,
      sessionCurrent: null,
      deferred: null,
      refreshedAt: '2026-11-28',
      providers: [],
    }));
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Chief', null), profile('Alpha', 'alpha')],
    }));
    api.listSessions = vi.fn(async () => [
      { ...session('chief', null), title: 'Bot Chat' },
      session('a', 'alpha'),
    ]);
    api.getHistory = vi.fn(async () => [
      {
        role: 'assistant' as const,
        rowId: 1,
        content: '```newcc-bot-draft\n{"displayName":"Beta","name":"beta"}\n```',
      },
    ]);
    vi.mocked(api.createProfile!).mockRejectedValueOnce(new Error('Profile already exists'));
    await mount();
    choose('Chief');
    const create = await timeline().findByRole('button', { name: 'Create Bot' });
    await waitFor(() => expect(create.matches(':disabled')).toBe(false));
    fireEvent.click(create);
    expect(await timeline().findByRole('alert')).toHaveProperty(
      'textContent',
      'This Bot ID is already in use. Choose a different name or ID.'
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(timeline().getByRole('button', { name: 'Edit name' })).toHaveProperty('disabled', false);
  });
  it('reconciles historical in-chat Bot drafts that already exist on the live roster into receipts', async () => {
    api.listModelOptions = vi.fn(async () => ({
      profile: null,
      current: null,
      sessionCurrent: null,
      deferred: null,
      refreshedAt: '2026-11-28',
      providers: [],
    }));
    api.getProfileCatalog = vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Chief', null), profile('Alpha', 'alpha')],
    }));
    api.listSessions = vi.fn(async () => [
      { ...session('chief', null), title: 'Bot Chat' },
      session('a', 'alpha'),
    ]);
    api.getHistory = vi.fn(async () => [
      {
        role: 'assistant' as const,
        rowId: 1,
        content: '```oria-bot-draft\n{"displayName":"Alpha","name":"alpha"}\n```',
      },
    ]);
    await mount();
    choose('Chief');
    expect(await timeline().findByText('Teammate created')).toBeTruthy();
    expect(timeline().queryByRole('button', { name: 'Create Bot' })).toBeNull();
    expect(timeline().getByRole('button', { name: 'Open Chat' })).toHaveProperty('disabled', false);
  });
  it('reports and retries profile settings failures without preventing conversation', async () => {
    const describeProfile = vi
      .fn()
      .mockRejectedValueOnce(new Error('Profile settings offline'))
      .mockResolvedValue(profileSettings('alpha'));
    Object.assign(window.electronAPI, {
      oriaCoreRuntime: { describeProfile, configureProfile: vi.fn() },
    });
    await mount();
    openBotSettings();
    const drawer = within(screen.getByRole('complementary', { name: 'Bot settings' }));
    expect(await drawer.findByRole('alert')).toHaveProperty(
      'textContent',
      'Profile settings offline'
    );
    send('Still works');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringMatching(/^Still works\n\n<oria-bot-delegation-context>/),
      })
    );
    fireEvent.click(drawer.getByRole('button', { name: 'Retry profile' }));
    expect(await drawer.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      '# alpha soul'
    );
    expect(drawer.queryByRole('alert')).toBeNull();
    expect(describeProfile).toHaveBeenCalledTimes(2);
  });
  it('includes the Default profile as Oria when only listProfiles is available', async () => {
    delete api.getProfileCatalog;
    api.listSessions = vi.fn(async () => []);
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('button', { name: 'Select Bot Oria' });
    choose('Oria');
    expect(screen.getByRole('heading', { level: 2, name: 'Oria' })).toBeTruthy();
    send('Personal');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'created',
        text: expect.stringMatching(/^Personal(?:\n\n<oria-bot-delegation-context>|$)/),
      })
    );
    expect(api.createSession).toHaveBeenCalledWith({
      workspaceKind: 'projectless',
      title: 'Bot Chat',
    });
  });
  it('does not send after unmount during a deferred session creation', async () => {
    api.listSessions = vi.fn(async () => []);
    const pending = deferred<Awaited<ReturnType<BotOriaCoreApi['createSession']>>>();
    api.createSession = vi.fn(() => pending.promise);
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('log');
    send('Do not send after closing');
    view.unmount();
    await act(async () =>
      pending.resolve({
        sessionId: 'late',
        storedSessionId: 'late',
        profile: 'alpha',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
      })
    );
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });
  it('preserves a pending conversation load when changing language', async () => {
    const pending = deferred<Awaited<ReturnType<BotOriaCoreApi['getHistory']>>>();
    api.getHistory = vi.fn(() => pending.promise);
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('log');
    const originalListeners = new Set(listeners);
    expect(originalListeners.size).toBeGreaterThan(0);
    view.rerender(<BotShell language="zh" onSwitchToWorkbench={vi.fn()} />);
    await act(async () =>
      pending.resolve([{ role: 'assistant', content: 'Language-independent history' }])
    );
    expect(await timeline().findByText('Language-independent history')).toBeTruthy();
    expect(listeners).toEqual(originalListeners);
    expect(api.getHistory).toHaveBeenCalledTimes(1);
  });
  it('uses the current language for runtime errors after the Bot Mode language changes', async () => {
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('log');
    await timeline().findByText('History a');
    view.rerender(<BotShell language="zh" onSwitchToWorkbench={vi.fn()} />);
    emit('turn.error', 'a', { error: 'OriaCoreJsonRpcError: admission_conflict' });
    expect(await screen.findByText('此对话暂不可用，请重新打开。')).toBeTruthy();
    expect(screen.queryByText(/OriaCoreJsonRpcError|admission_conflict/)).toBeNull();
  });
  it('ignores unscoped and duplicate terminal events and reuses the long-running thread', async () => {
    await mount();
    send('First');
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalled());
    emit('message.delta', '', { text: 'Unscoped' });
    emit('message.complete', 'a', { text: 'Final reply' });
    emit('message.complete', 'a', { text: 'Final reply' });
    expect(timeline().getAllByText('Final reply')).toHaveLength(1);
    expect(timeline().queryByText('Unscoped')).toBeNull();
    send('Second');
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenLastCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringMatching(/^Second\n\n<oria-bot-delegation-context>/),
      })
    );
    expect(api.createSession).not.toHaveBeenCalled();
  });
  it('mounts and unsubscribes correctly under React StrictMode', async () => {
    const view = render(
      <StrictMode>
        <BotShell language="en" onSwitchToWorkbench={vi.fn()} />
      </StrictMode>
    );
    await screen.findByRole('log');
    expect(await timeline().findByText('History a')).toBeTruthy();
    emit('message.delta', 'a', { text: 'Hello from StrictMode' });
    expect(timeline().getAllByText('Hello from StrictMode')).toHaveLength(1);
    emit('message.complete', 'a', { text: 'Hello from StrictMode' });
    view.unmount();
    expect(listeners.size).toBe(0);
  });
  it('renders system digest cards and submits multiline text with Ctrl+Enter', async () => {
    await mount();
    expect(screen.getByRole('button', { name: 'New Bot / Group', exact: true }).textContent).toBe(
      ''
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'First line\nSecond line' },
    });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), {
      key: 'Enter',
      ctrlKey: true,
    });
    await waitFor(() =>
      expect(api.submitPrompt).toHaveBeenCalledWith({
        submissionId: expect.any(String),
        sessionId: 'a',
        text: expect.stringMatching(/^First line\nSecond line\n\n<oria-bot-delegation-context>/),
      })
    );
    await act(async () => emit('routine.completed', 'a', { text: 'Daily digest finished' }));
    expect(timeline().getByText('Daily digest finished')).toBeTruthy();
  });
  it('surfaces an unavailable Hermes bridge', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
    const switchMode = vi.fn();
    render(<BotShell language="en" onSwitchToWorkbench={switchMode} />);
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'The assistant could not update. Please try again.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
    expect(switchMode).toHaveBeenCalledExactlyOnceWith();
  });
  it('retries a failed event subscription before sending any prompt', async () => {
    api.onEvent = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('Events disconnected');
      })
      .mockImplementation((fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      });
    await mount();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'The assistant could not update. Please try again.'
    );
    send('After reconnect');
    expect(api.submitPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    send('After reconnect');
    await waitFor(() => expect(api.submitPrompt).toHaveBeenCalled());
    emit('message.delta', 'a', { text: 'Connected reply' });
    expect(timeline().getByText('Connected reply')).toBeTruthy();
  });
  it('ignores a pre-creation session snapshot after a new thread is created', async () => {
    const snapshot = deferred<BotSession[]>();
    api.listSessions = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockImplementation(() => snapshot.promise);
    const creation = deferred<Awaited<ReturnType<BotOriaCoreApi['createSession']>>>();
    api.createSession = vi.fn(() => creation.promise);
    const { result } = renderHook(() => useBotShell('en'));
    await waitFor(() => expect(result.current.selectedProfile).toBe('alpha'));
    let sending!: Promise<boolean>;
    let refreshing!: Promise<void>;
    act(() => {
      sending = result.current.sendPrompt('Create thread');
    });
    act(() => {
      refreshing = result.current.refresh();
    });
    await act(async () => {
      creation.resolve({
        sessionId: 'new-a',
        storedSessionId: 'new-a',
        profile: 'alpha',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
      });
      await sending;
    });
    await act(async () => {
      snapshot.resolve([]);
      await refreshing;
    });
    emit('message.delta', 'new-a', { text: 'New thread reply' });
    expect(result.current.thread.draft).toBe('New thread reply');
    expect(result.current.loading).toBe(false);
  });
});

describe('Bot shell centering with a docked drawer', () => {
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(botShellStyles);
    expect(match, selector).toBeTruthy();
    return match![1];
  };

  it('does not double-count the docked drawer in the chat column', () => {
    expect(botShellStyles).not.toMatch(/\.bot-chat-column\s*\{[^}]*padding-right/);
    expect(botShellStyles).not.toContain(
      ".bot-conversation[data-drawer-open='true'] .bot-chat-column"
    );
    expect(rule(".bot-conversation[data-drawer-open='true']")).toContain(
      '--bot-drawer-space: calc(var(--bot-drawer-width) + 12px)'
    );
  });

  it('vertically centres the empty thread between header and composer', () => {
    expect(rule('.bot-timeline')).toMatch(/display:\s*flex/);
    expect(rule('.bot-timeline')).toMatch(/flex-direction:\s*column/);
    expect(rule('.bot-messages')).toMatch(/flex:\s*1 0 auto/);
    expect(rule('.bot-messages > .bot-empty')).toMatch(/margin:\s*auto 0/);
  });

  it('keeps the timeline scrollable and aligns a rounded assistant bubble with its turn tail', () => {
    const timeline = rule('.bot-timeline');
    expect(timeline).toMatch(/overflow-y:\s*auto/);
    expect(timeline).not.toContain('scrollbar-gutter');
    const assistant = rule('.bot-turn > .bot-message--assistant');
    expect(assistant).toContain('padding: 12px 16px');
    expect(assistant).toContain('border-radius: var(--oria-radius-md)');
    expect(assistant).toContain(
      'background: color-mix(in srgb, var(--oria-surface-card) 58%, transparent)'
    );
    expect(rule('.bot-turn--assistant')).toContain('width: 100%');
    for (const part of [assistant, rule('.bot-turn > .bot-turn-tail')]) {
      expect(part).toMatch(/(?:^|\s)width:\s*100%;/);
      expect(part).toContain('max-width: 100%');
      expect(part).toContain('align-self: flex-start');
    }
    expect(rule('.bot-turn--user')).toContain('max-width: 64%');
    expect(rule(".bot-stage[data-stage-open='true'] .bot-drawer")).toContain('display: none');
  });
});

describe('material handoff availability and receipts', () => {
  const source: BotMaterialSource = {
    kind: 'bot',
    conversationId: 'a',
    entityId: 'profile:alpha',
    title: 'Alpha',
    messageId: 'm1',
    originalText: '第一段原文。\n第二段原文。',
  };
  const targets: BotMaterialTarget[] = [
    { kind: 'bot', id: 'profile:beta', name: 'Beta', available: true },
    {
      kind: 'bot',
      id: 'profile:paper-plane',
      name: '纸飞机',
      available: false,
      unavailableReason: 'cli-backend',
    },
    { kind: 'group', id: 'group:prep', name: '筹备群', available: true },
  ];

  it('keeps CLI-backed recipients visible but disabled with a plain-language reason and renders a read-only preview card', () => {
    render(
      <BotMaterialHandoff
        source={source}
        targets={targets}
        language="zh"
        onDeliver={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const unavailable = screen.getByRole('option', { name: /纸飞机.*暂不支持接收转发/ });
    expect(unavailable).toHaveProperty('disabled', true);
    expect(screen.getByRole('option', { name: /Beta/ })).toHaveProperty('disabled', false);
    const preview = document.querySelector('[data-bot-forward-preview]');
    expect(preview?.textContent).toContain('第一段原文。');
    expect(preview?.textContent).toContain('第二段原文。');
    expect(screen.getByLabelText('转发附言')).toHaveProperty('value', '');
  });

  it('lists a CLI-backed Bot candidate without dropping it from the handoff choices', () => {
    localStorage.setItem(
      'new-cc-bot-backend:v1',
      JSON.stringify({ 'paper-plane': { engine: 'codex-cli' } })
    );
    try {
      expect(
        materialHandoffCandidates(
          [
            { kind: 'direct', id: 'profile:alpha', displayName: 'Alpha', profile: 'alpha' },
            {
              kind: 'direct',
              id: 'profile:paper-plane',
              displayName: '纸飞机',
              profile: 'paper-plane',
            },
          ],
          [{ room_id: 'group:prep', name: '筹备群' }],
          'profile:alpha'
        )
      ).toEqual([
        {
          kind: 'bot',
          id: 'profile:paper-plane',
          name: '纸飞机',
          profile: 'paper-plane',
          available: false,
          unavailableReason: 'cli-backend',
        },
        { kind: 'group', id: 'group:prep', name: '筹备群', available: true },
      ]);
    } finally {
      localStorage.removeItem('new-cc-bot-backend:v1');
    }
  });

  it('rechecks the backend when sending and reports a definite refusal without losing the note or preview', async () => {
    const deliver = vi.fn(async (): Promise<BotMaterialDeliveryOutcome> => ({
      status: 'not-accepted',
      reason: 'unsupported',
    }));
    render(
      <BotMaterialHandoff
        source={source}
        targets={targets}
        language="zh"
        onDeliver={deliver}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('option', { name: /Beta/ }));
    fireEvent.change(screen.getByLabelText('转发附言'), { target: { value: '请帮我核对' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByText(/Beta 暂不支持接收转发，未发送/)).toBeTruthy();
    expect(deliver).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('转发附言')).toHaveProperty('value', '请帮我核对');
    expect(screen.getByRole('option', { name: /Beta/ })).toHaveProperty('disabled', false);
    expect(screen.queryByRole('button', { name: '前往对话' })).toBeNull();
  });

  it('does not send twice while the first submission is still pending and auto-closes via onAccepted', async () => {
    const pending = Promise.withResolvers<BotMaterialDeliveryOutcome>();
    const deliver = vi.fn(() => pending.promise);
    const onAccepted = vi.fn();
    render(
      <BotMaterialHandoff
        source={source}
        targets={targets}
        language="zh"
        onDeliver={deliver}
        onAccepted={onAccepted}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('option', { name: /Beta/ }));
    const submit = screen.getByRole('button', { name: '发送' });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(deliver).toHaveBeenCalledOnce();
    await act(async () => pending.resolve({ status: 'accepted' }));
    expect(onAccepted).toHaveBeenCalledWith(targets[0]);
  });

  it('retries an unconfirmed handoff with the original receipt silently without exposing receipt UI', async () => {
    let attempts = 0;
    const deliver = vi.fn(
      async (
        _target: BotMaterialTarget,
        _text: string,
        _receiptId: string
      ): Promise<BotMaterialDeliveryOutcome> =>
        ++attempts === 1 ? { status: 'unconfirmed' } : { status: 'accepted' }
    );
    const open = vi.fn();
    render(
      <BotMaterialHandoff
        source={source}
        targets={targets}
        language="zh"
        onDeliver={deliver}
        onOpenConversation={open}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('option', { name: /Beta/ }));
    fireEvent.change(screen.getByLabelText('转发附言'), { target: { value: '顺便看下第二段' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByText(/未收到送达确认/)).toBeTruthy();
    expect(screen.queryByText(/回执编号/)).toBeNull();
    const firstReceipt = deliver.mock.calls[0][2];
    expect(deliver.mock.calls[0][1]).toContain('顺便看下第二段');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(deliver).toHaveBeenCalledTimes(2));
    expect(deliver.mock.calls[1][2]).toBe(firstReceipt);
    expect(screen.queryByText(/回执编号/)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: '前往对话' }));
    expect(open).toHaveBeenCalledWith(targets[0]);
  });

  it('rechecks a direct recipient in useBotShell before submitting material', async () => {
    localStorage.setItem(
      'new-cc-bot-backend:v1',
      JSON.stringify({ beta: { engine: 'codex-cli' } })
    );
    try {
      const { result } = renderHook(() => useBotShell('zh'));
      await waitFor(() => expect(result.current.loading).toBe(false));
      let accepted: boolean | undefined;
      await act(async () => {
        accepted = await result.current.sendHandoff?.('profile:beta', '正文', 'receipt-1');
      });
      expect(accepted).toBe(false);
      expect(api.submitPrompt).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem('new-cc-bot-backend:v1');
    }
  });

  it('delivers a forward into an unselected recipient Bot’s existing session instead of creating a duplicate session', async () => {
    const { result } = renderHook(() => useBotShell('zh'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    let accepted: boolean | undefined;
    await act(async () => {
      accepted = await result.current.sendHandoff?.('profile:beta', '转发内容', 'receipt-existing');
    });
    expect(accepted).toBe(true);
    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.submitPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'b',
        submissionId: 'receipt-existing',
      })
    );
  });

  it('submits on Enter and preserves newline on Shift+Enter in the multiline note composer', async () => {
    const deliver = vi.fn(async (): Promise<BotMaterialDeliveryOutcome> => ({
      status: 'accepted',
    }));
    const onAccepted = vi.fn();
    render(
      <BotMaterialHandoff
        source={source}
        targets={targets}
        language="zh"
        onDeliver={deliver}
        onAccepted={onAccepted}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('option', { name: /Beta/ }));
    const note = screen.getByLabelText('转发附言');
    fireEvent.change(note, { target: { value: '第一行说明' } });
    fireEvent.keyDown(note, { key: 'Enter', shiftKey: true });
    expect(deliver).not.toHaveBeenCalled();
    fireEvent.keyDown(note, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith(targets[0]));
    expect(deliver).toHaveBeenCalledOnce();
  });

  it('opens the forwarded conversation from the floating toast and auto-dismisses when idle', () => {
    vi.useFakeTimers();
    try {
      const open = vi.fn();
      const dismiss = vi.fn();
      render(
        <BotForwardToast
          target={targets[0]}
          language="zh"
          duration={2000}
          onOpenConversation={open}
          onDismiss={dismiss}
        />
      );
      const toast = document.querySelector('[data-bot-forward-toast]') as HTMLElement;
      expect(toast.textContent).toContain('已转发给 Beta');
      fireEvent.mouseEnter(toast);
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(dismiss).not.toHaveBeenCalled();
      fireEvent.click(within(toast).getByRole('button', { name: '前往对话' }));
      expect(open).toHaveBeenCalledWith(targets[0]);
      fireEvent.mouseLeave(toast);
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(dismiss).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
