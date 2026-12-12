import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BotConversationPane,
  botComposerDrafts,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import { BotListSidebar } from '../../src/modules/bot-shell/components/BotListSidebar';
import { BotGatewayStatusContext } from '../../src/modules/bot-shell/components/BotOrb';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotCardView, BotLanguage } from '../../src/modules/bot-shell/model/types';
import { writeBotBackendConfig } from '../../src/shared/lib/botBackendStorage';
import { useAppStore } from '../../src/stores/useAppStore';

const card = (patch: Partial<BotCardView> = {}): BotCardView => ({
  id: 'alpha',
  profile: 'alpha',
  displayName: 'Alpha',
  subtitle: '',
  updatedAt: null,
  running: false,
  linkedSessionCount: 0,
  linkedRoutineCount: 0,
  kind: 'direct',
  ...patch,
});
function controller(patch: Partial<BotShellController> = {}): BotShellController {
  return {
    selectedBot: card(),
    activeSessionId: 'session-alpha',
    thread: {
      messages: [],
      draft: '',
      running: false,
      loading: false,
      loaded: true,
      revision: 0,
      error: null,
    },
    running: false,
    loading: false,
    error: null,
    drawerTab: null,
    info: { loading: false, routines: [], memory: null, memories: null, errors: {} },
    archives: [],
    allCards: [card()],
    cards: [card()],
    sendPrompt: vi.fn(async () => true),
    stopTurn: vi.fn(async () => {}),
    setDrawerTab: vi.fn(),
    retryConversation: vi.fn(),
    selectBot: vi.fn(),
    modelState: {
      catalog: null,
      selection: null,
      loading: false,
      saving: false,
      error: null,
      feedback: null,
      confirmation: null,
    },
    updateBotAppearance: vi.fn(),
    randomizeBotAppearance: vi.fn(),
    setBotModel: vi.fn(async () => true),
    ...patch,
  } as BotShellController;
}
function bridge(available = true) {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: available ? { cliAgentBot: { run: vi.fn(), cancel: vi.fn(), onEvent: vi.fn() } } : {},
  });
}
function fileTransfer() {
  const file = new File(['example'], 'note.txt', { type: 'text/plain' });
  return {
    files: [file],
    items: [{ kind: 'file', getAsFile: () => file }],
    types: ['Files'],
  };
}
function pane(
  c: BotShellController,
  language: BotLanguage = 'en',
  inspect = vi.fn(),
  status = 'stopped'
) {
  return (
    <BotGatewayStatusContext.Provider value={status}>
      <BotConversationPane language={language} controller={c} onInspectInWorkbench={inspect} />
    </BotGatewayStatusContext.Provider>
  );
}
function sidebar(cards: BotCardView[], collapsed = false) {
  return render(
    <BotGatewayStatusContext.Provider value="stopped">
      <BotListSidebar
        language="en"
        cards={cards}
        selectedProfile="alpha"
        selectedCardId="alpha"
        search=""
        onSearch={vi.fn()}
        onSelect={vi.fn()}
        onCreate={vi.fn(async () => true)}
        canCreate
        creating={false}
        loading={false}
        onSwitchToWorkbench={vi.fn()}
        collapsed={collapsed}
      />
    </BotGatewayStatusContext.Provider>
  );
}
beforeEach(() => {
  localStorage.clear();
  botComposerDrafts.clear();
  bridge();
  useAppStore.setState((state) => ({
    settings: { ...state.settings, voiceDictationEnabled: false },
  }));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  botComposerDrafts.clear();
  vi.restoreAllMocks();
});

describe('CLI Bot conversation lifecycle UI', () => {
  it.each(['en', 'zh'] as const)(
    'blocks CLI file drop and paste with an explanatory tooltip in %s',
    async (language) => {
      writeBotBackendConfig('alpha', { engine: 'codex-cli' });
      const c = controller({ activeSessionId: 'cli-bot:alpha' });
      render(pane(c, language));
      const input = screen.getByRole('textbox', { name: language === 'zh' ? '消息' : 'Message' });
      const tooltip =
        language === 'zh'
          ? 'CLI Bot 暂不支持附件'
          : 'Attachments are not supported for CLI Bots yet';
      expect(input.closest('form')?.getAttribute('title')).toBe(tooltip);
      fireEvent.dragEnter(input.closest('main')!, { dataTransfer: fileTransfer() });
      expect(document.querySelector('[data-bot-drop-indicator]')).toBeNull();
      fireEvent.drop(input.closest('main')!, { dataTransfer: fileTransfer() });
      fireEvent.paste(input, { clipboardData: fileTransfer() });
      expect(screen.getByRole('alert').textContent).toBe(tooltip);
      expect(screen.queryByText('note.txt')).toBeNull();
      fireEvent.change(input, { target: { value: 'Hello' } });
      fireEvent.click(
        screen.getByRole('button', { name: language === 'zh' ? '发送' : 'Send', exact: true })
      );
      await waitFor(() => expect(c.sendPrompt).toHaveBeenCalledWith('Hello', []));
    }
  );

  it('retains attachments rejected by the controller and clears them only after acceptance', async () => {
    const sendPrompt = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(pane(controller({ sendPrompt })));
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.paste(input, { clipboardData: fileTransfer() });
    await screen.findByText('note.txt');
    fireEvent.change(input, { target: { value: 'Read this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send', exact: true }));
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(1));
    expect(screen.getByText('note.txt')).toBeTruthy();
    expect(input).toHaveProperty('value', 'Read this');
    fireEvent.click(screen.getByRole('button', { name: 'Send', exact: true }));
    await waitFor(() => expect(screen.queryByText('note.txt')).toBeNull());
    expect(input).toHaveProperty('value', '');
  });

  it('retains pre-existing attachments and text when the direct Bot switches to CLI', async () => {
    const c = controller();
    const view = render(pane(c));
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.paste(input, { clipboardData: fileTransfer() });
    await screen.findByText('note.txt');
    fireEvent.change(input, { target: { value: 'Keep my attachment' } });
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    view.rerender(pane(c));
    fireEvent.click(screen.getByRole('button', { name: 'Send', exact: true }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Attachments are not supported')
    );
    expect(c.sendPrompt).not.toHaveBeenCalled();
    expect(screen.getByText('note.txt')).toBeTruthy();
    expect(input).toHaveProperty('value', 'Keep my attachment');
  });

  it('hides workbench inspection for virtual CLI sessions and preserves it for real sessions', () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    const inspect = vi.fn();
    const view = render(
      pane(controller({ activeSessionId: 'cli-bot:alpha', drawerTab: 'settings' }), 'en', inspect)
    );
    expect(screen.queryByRole('button', { name: 'Inspect in Workbench' })).toBeNull();
    view.rerender(
      pane(controller({ activeSessionId: 'real-session', drawerTab: null }), 'en', inspect)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Inspect in Workbench' }));
    expect(inspect).toHaveBeenCalledWith('real-session');
  });

  it.each([false, true])(
    'uses CLI bridge availability while Hermes is stopped (running=%s)',
    (running) => {
      writeBotBackendConfig('alpha', { engine: 'claude-code' });
      render(pane(controller({ running, activeSessionId: 'cli-bot:alpha' })));
      expect(document.querySelector('.bot-header .bot-subtitle')).toBeNull();
      const orb = document.querySelector('.bot-header [data-bot-orb]');
      expect(orb?.getAttribute('data-gateway-state')).toBe('ready');
      expect(orb?.getAttribute('title')).not.toBe('Offline');
    }
  );

  it('shows unavailable CLI bridge even when Hermes is ready', () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    bridge(false);
    render(pane(controller({ activeSessionId: 'cli-bot:alpha' }), 'en', vi.fn(), 'ready'));
    expect(document.querySelector('.bot-header .bot-subtitle')).toBeNull();
    expect(
      document.querySelector('.bot-header [data-bot-orb]')?.getAttribute('data-gateway-state')
    ).toBe('unavailable');
  });

  it.each(['direct', 'group'] as const)(
    'keeps attachment support and Hermes status for a pinned %s session sharing a CLI profile',
    async (kind) => {
      writeBotBackendConfig('alpha', { engine: 'codex-cli' });
      render(
        pane(
          controller({
            selectedBot: card({ kind, sessionId: 'pinned' }),
            activeSessionId: 'pinned',
          })
        )
      );
      const input = screen.getByRole('textbox', { name: 'Message' });
      expect(document.querySelector('.bot-header .bot-subtitle')).toBeNull();
      expect(
        document.querySelector('.bot-header [data-bot-orb]')?.getAttribute('data-gateway-state')
      ).toBe('stopped');
      fireEvent.paste(input, { clipboardData: fileTransfer() });
      expect(await screen.findByText('note.txt')).toBeTruthy();
    }
  );
});

describe('CLI Bot sidebar status isolation', () => {
  it('limits the CLI badge and bridge availability to the direct identity card', () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    sidebar([
      card(),
      card({ id: 'pinned', displayName: 'Pinned Alpha', sessionId: 'pinned' }),
      card({ id: 'group', displayName: 'Shared Group', kind: 'group', sessionId: 'group' }),
    ]);
    const direct = screen.getByRole('button', { name: 'Select Bot Alpha', exact: true });
    expect(within(direct).getByText('CLI')).toBeTruthy();
    expect(direct.querySelector('[data-bot-orb]')?.getAttribute('data-gateway-state')).toBe(
      'ready'
    );
    for (const name of ['Pinned Alpha', 'Shared Group']) {
      const pinned = screen.getByRole('button', { name: `Select Bot ${name}`, exact: true });
      expect(within(pinned).queryByText('CLI')).toBeNull();
      expect(pinned.querySelector('[data-bot-orb]')?.getAttribute('data-gateway-state')).toBe(
        'stopped'
      );
    }
  });

  it('marks a direct CLI Bot unavailable when its bridge is missing', () => {
    writeBotBackendConfig('alpha', { engine: 'claude-code' });
    bridge(false);
    sidebar([card()]);
    const direct = screen.getByRole('button', { name: 'Select Bot Alpha', exact: true });
    expect(direct.querySelector('[data-bot-orb]')?.getAttribute('data-gateway-state')).toBe(
      'unavailable'
    );
    expect(direct.querySelector('.bot-card-online')).toBeNull();
  });

  it('keeps an idle CLI tooltip quiet without a redundant status row', () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    sidebar([card()], true);
    fireEvent.focus(screen.getByRole('button', { name: 'Select Bot Alpha', exact: true }));
    expect(screen.getByRole('tooltip').querySelector('.bot-bio-status')).toBeNull();
    expect(screen.getByRole('tooltip').textContent).toContain('Alpha');
  });
});
