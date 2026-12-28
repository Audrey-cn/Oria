import '@testing-library/jest-dom/vitest';
import { useLayoutEffect } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { IpcRenderer } from 'electron';
import { createNotificationsApi } from '../../electron/preload-api/notifications';
import { createMainCompanionApi } from '../../electron/preload-api/main-companion';
import QuickApp from '../../src/QuickApp';
import { CompanionMicroPanel } from '../../src/companion/CompanionMicroPanel';
import type { BotHostEvent } from '../../src/modules/bot-shell/model/types';
import { useBotShellMode } from '../../src/modules/bot-shell/hooks/useBotShellMode';
import {
  BotRuntimeProvider,
  useOptionalBotRuntime,
} from '../../src/modules/bot-shell/context/BotRuntimeContext';
import {
  cancelChiefPrompt,
  getChiefCompanionState,
  isChiefPromptReady,
  submitChiefPrompt,
} from '../../src/modules/bot-shell';
import type {
  CompanionMissionSnapshot,
  CompanionTargetSummary,
  CompanionTurnState,
} from '../../electron/shared/companion';
import { useCompanionBridge } from '../../src/modules/oria-shell/hooks/useCompanionBridge';
import type { MissionControlState } from '../../src/modules/oria-shell/hooks/useMissionControlState';
const snapshot = {
  runningCount: 1,
  pendingApprovalCount: 1,
  deliveredCount: 0,
  items: [
    {
      id: 'approval:a',
      title: '允许操作',
      detail: '确认执行',
      status: 'pending-approval',
      approvalId: 'a',
      decisions: ['approve', 'reject'],
    },
  ],
  chiefBotAppearance: { silhouette: 'saturn', accentColor: '#abcdef', name: 'Oria' },
};
const targets: CompanionTargetSummary[] = [
  { id: 'chief', ref: { kind: 'chief' }, name: 'Oria', appearance: snapshot.chiefBotAppearance },
  {
    id: 'bot:research',
    ref: { kind: 'bot', profileId: 'research' },
    name: '研究助手',
    running: true,
  },
  { id: 'group:room-1', ref: { kind: 'group', roomId: 'room-1' }, name: '产品群', memberCount: 3 },
];
function setup(mode: 'companion' | 'companion-popover' = 'companion') {
  const api = {
    surface: 'companion',
    getDock: vi.fn().mockResolvedValue({ edge: 'right', yRatio: 0.7 }),
    getMissionState: vi.fn().mockResolvedValue(snapshot),
    onMissionState: vi.fn(() => () => {}),
    onTriggerScreenLookup: vi.fn(() => () => {}),
    setExpanded: vi.fn().mockResolvedValue(undefined),
    restoreMain: vi.fn(),
    snapToEdge: vi.fn(),
    setHalfHidden: vi.fn(),
    approvalAction: vi.fn().mockResolvedValue('succeeded'),
    screenLookup: vi.fn(),
  };
  vi.stubGlobal('electronAPI', { companion: api });
  window.history.replaceState({}, '', `?mode=${mode}`);
  return api;
}
afterEach(() => {
  cleanup();
  // Let jsdom's own render-frame timer fire before restoring real timers; a
  // fake timer discarded mid-flight would wedge jsdom's scheduler for later tests.
  if (vi.isFakeTimers()) vi.advanceTimersByTime(20);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

it('settles the hero orb without animating the rest of the window', () => {
  let land!: () => void;
  vi.stubGlobal('electronAPI', {
    companion: {
      surface: 'main',
      onGenieCollapse: () => () => {},
      onApprovalAction: () => () => {},
      onHomeDive: (callback: () => void) => {
        land = callback;
        return () => {};
      },
      updateMissionState: vi.fn().mockResolvedValue(undefined),
    },
  });
  function MainSurface() {
    const mission = { inProgress: [], needsReview: [], delivered: [] } as MissionControlState;
    useCompanionBridge(mission, true, false);
    return (
      <div data-companion-shell>
        <button className="bot-card--hero">
          <span data-testid="hero-orb" className="bot-orb--hero" />
        </button>
      </div>
    );
  }
  const { container } = render(<MainSurface />);
  const orb = screen.getByTestId('hero-orb');
  vi.spyOn(orb, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);

  act(land);

  expect(orb).toHaveClass('oria-home-dive-arrival');
  expect(container.firstElementChild).not.toHaveClass('oria-home-dive-entering');
});

it('honors a native Bot Studio request received before the shell mounts', async () => {
  const ipc = new EventEmitter();
  const notifications = createNotificationsApi(ipc as unknown as IpcRenderer);
  vi.stubGlobal('electronAPI', { notifications });
  const openSession = vi.fn();
  notifications.onNavigate(openSession);
  ipc.emit('notifications:navigate', {}, { kind: 'switch-mode', mode: 'bots' });

  function MainSurface() {
    const { isBotsMode } = useBotShellMode('en');
    return <output>{isBotsMode ? 'Bot Studio' : 'Workbench'}</output>;
  }
  render(<MainSurface />);

  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Bot Studio'));
  expect(openSession).not.toHaveBeenCalled();
  act(() => {
    ipc.emit('notifications:navigate', {}, { kind: 'switch-mode', mode: 'workbench' });
  });
  expect(screen.getByRole('status')).toHaveTextContent('Workbench');
});

it('buffers a Companion restore target without replacing shell navigation', () => {
  const ipc = new EventEmitter() as unknown as IpcRenderer;
  const companion = createMainCompanionApi(ipc);
  const notifications = createNotificationsApi(ipc);
  const switchMode = vi.fn();
  const focusMode = vi.fn();
  notifications.onSwitchMode(switchMode);
  ipc.emit('companion:restore-mode', {}, 'bots');
  companion.onRestoreMode(focusMode);
  ipc.emit('notifications:navigate', {}, { kind: 'switch-mode', mode: 'bots' });
  expect(focusMode).toHaveBeenCalledExactlyOnceWith('bots');
  expect(switchMode).toHaveBeenCalledExactlyOnceWith('bots');
});

describe('companion renderer', () => {
  it('sends through the mounted Chief Bot session while another Bot is selected', async () => {
    const session = (id: string, profile: string | null) => ({
      sessionId: id,
      storedSessionId: id,
      profile,
      title: 'Bot Chat',
      workspaceKind: 'projectless',
      source: 'desktop',
      updatedAt: '2026-12-04T00:00:00Z',
    });
    let receiveEvent!: (event: BotHostEvent) => void;
    const oriaCore = {
      listProfiles: vi.fn(async () => ['research']),
      listSessions: vi.fn(async () => [
        session('chief-existing', null),
        session('other', 'research'),
      ]),
      activateSession: vi.fn(async () => {}),
      getHistory: vi.fn(async (id: string) =>
        id === 'chief-existing'
          ? [
              {
                role: 'user',
                content:
                  'Yesterday\n\n<oria-bot-delegation-context>hidden</oria-bot-delegation-context>',
                rowId: 1,
              },
            ]
          : []
      ),
      createSession: vi.fn(),
      submitPrompt: vi.fn(async () => ({ accepted: true })),
      interrupt: vi.fn(async () => ({ accepted: true })),
      onEvent: vi.fn((receive: typeof receiveEvent) => {
        receiveEvent = receive;
        return () => {};
      }),
    };
    vi.stubGlobal('electronAPI', { companion: { surface: 'main' }, oriaCore });
    const bot = renderHook(() => useOptionalBotRuntime()!.shell, {
      wrapper: ({ children }) => <BotRuntimeProvider language="en">{children}</BotRuntimeProvider>,
    });
    await waitFor(() => expect(isChiefPromptReady()).toBe(true));
    act(() => bot.result.current.selectProfile('research'));
    const attachmentIds = ['sha256:' + 'a'.repeat(64)];
    await act(async () => {
      expect(await submitChiefPrompt({ text: 'What did we discuss?', attachmentIds })).toBe(true);
    });
    expect(oriaCore.createSession).not.toHaveBeenCalled();
    expect(oriaCore.submitPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'chief-existing',
        attachmentIds,
      })
    );
    expect(bot.result.current.selectedProfile).toBe('research');
    expect(getChiefCompanionState()?.conversation.map((entry) => entry.text)).toEqual([
      'Yesterday',
      'What did we discuss?',
    ]);
    expect(getChiefCompanionState()?.turnState.status).toBe('thinking');
    await act(async () => expect(await cancelChiefPrompt()).toBe(true));
    expect(oriaCore.interrupt).toHaveBeenCalledExactlyOnceWith('chief-existing');
    oriaCore.getHistory.mockClear();
    act(() =>
      receiveEvent({
        type: 'turn.interrupted',
        session_id: 'chief-existing',
        receivedAt: Date.now(),
        payload: {},
      })
    );
    await waitFor(() => expect(oriaCore.getHistory).toHaveBeenCalledWith('chief-existing'));
  });

  it('inserts a featured slash command from the compact menu without sending', async () => {
    const api = setup('companion-popover');
    const send = vi.fn();
    Object.assign(api, { sendQuickMessageWithContext: send });
    await act(async () => render(<QuickApp />));

    const composer = screen.getByRole<HTMLTextAreaElement>('textbox');
    fireEvent.focus(composer);
    fireEvent.change(composer, { target: { value: '/' } });
    const menu = screen.getByRole('listbox');
    expect(menu).toHaveStyle({ maxHeight: '168px' });
    expect(menu.closest('.companion-composer')).toBe(composer.closest('form'));
    fireEvent.keyDown(composer, { key: 'ArrowUp' });
    expect(within(menu).getByRole('option', { selected: true })).toHaveTextContent('/skills');
    fireEvent.keyDown(composer, { key: 'Tab' });
    expect(composer.value).toBe('/skills ');
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.change(composer, { target: { value: '/p' } });
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(composer.value).toBe('/p');
    expect(send).not.toHaveBeenCalled();
  });

  it('deduplicates the optimistic prompt and unlocks after the shared turn completes', async () => {
    const api = setup('companion-popover');
    const send = vi.fn().mockResolvedValue(undefined);
    let publish!: (value: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      sendQuickMessageWithContext: send,
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
    });
    render(<QuickApp />);
    const composer = screen.getByRole('textbox');
    fireEvent.change(composer, { target: { value: '昨天聊了什么？' } });
    fireEvent.submit(composer.closest('form')!);
    fireEvent.submit(composer.closest('form')!);
    expect(send).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '停止生成' })).toBeEnabled();
    const chiefConversation = [
      {
        id: 'new',
        role: 'user' as const,
        text: '[Image attached at: /tmp/peek.png]\n昨天聊了什么？',
      },
    ];
    const current = {
      ...snapshot,
      items: [],
      engineStatus: 'ready' as const,
      chiefSessionId: 'chief',
      chiefConversation,
      chiefTurnState: { status: 'tool' as const, activeTool: 'Search' },
    };
    act(() => publish(current));
    expect(screen.getAllByText(/昨天聊了什么？/)).toHaveLength(1);
    expect(screen.getByText('正在使用工具 · Search…')).toBeInTheDocument();
    fireEvent.change(composer, { target: { value: '谢谢' } });
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull();
    act(() =>
      publish({
        ...current,
        chiefConversation: [
          ...chiefConversation,
          { id: 'answer', role: 'assistant', text: '我们聊了演出。' },
        ],
        chiefTurnState: { status: 'idle' },
      })
    );
    expect(screen.getByText('我们聊了演出。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发送' })).toBeEnabled();
    await act(async () => {
      await send.mock.results[0].value;
    });
    expect(composer).toHaveValue('谢谢');
  });

  it('drops an unmatched optimistic prompt when a new Chief reply arrives', async () => {
    const api = setup('companion-popover');
    const oldReply = { id: 'old', role: 'assistant' as const, text: 'Earlier reply' };
    let publish!: (value: CompanionMissionSnapshot) => void;
    let status!: (value: CompanionTurnState) => void;
    const chief = { ...snapshot, items: [], chiefSessionId: 'chief' };
    Object.assign(api, {
      sendQuickMessageWithContext: vi.fn().mockResolvedValue(undefined),
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
      onTurnStatus: (callback: typeof status) => {
        status = callback;
        return () => {};
      },
    });
    render(<QuickApp />);
    act(() =>
      publish({
        ...chief,
        chiefConversation: [oldReply],
        chiefTurnState: { status: 'idle' },
      })
    );
    act(() => status({ status: 'error', error: 'Old fallback error' }));
    const composer = screen.getByRole('textbox');
    fireEvent.change(composer, { target: { value: 'Question' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(screen.getByText('Question')).toBeInTheDocument();
    expect(screen.queryByText('Old fallback error')).toBeNull();
    act(() =>
      publish({
        ...chief,
        chiefConversation: [oldReply],
        chiefTurnState: { status: 'idle' },
      })
    );
    expect(screen.getByText('Question')).toBeInTheDocument();
    const newReply = { id: 'answer', role: 'assistant' as const, text: 'New reply' };
    await act(async () =>
      publish({
        ...chief,
        chiefConversation: [oldReply, newReply],
        chiefTurnState: { status: 'idle' },
      })
    );
    expect(screen.queryByText('Question')).toBeNull();
    expect(screen.getAllByText('New reply')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '免持语音对话' })).toBeInTheDocument();
  });

  it('follows streaming at the bottom and jumps to the latest reply on focus', async () => {
    const api = setup('companion-popover');
    let publish!: (value: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
    });
    const { container } = render(<QuickApp />);
    const current = { ...snapshot, items: [] };
    const stream = (streamingText: string) =>
      publish({
        ...current,
        chiefTurnState: { status: 'streaming', streamingText },
      });
    act(() => stream('First'));
    const scroller = container.querySelector<HTMLElement>('.companion-conversation')!;
    Object.defineProperties(scroller, {
      scrollHeight: { value: 400 },
      clientHeight: { value: 120 },
    });
    act(() => stream('Next'));
    await waitFor(() => expect(scroller.scrollTop).toBe(400));
    scroller.scrollTop = 10;
    fireEvent.scroll(scroller);
    act(() => stream('More'));
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(scroller.scrollTop).toBe(10);
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(scroller.scrollTop).toBe(400));
  });

  it('keeps a click before passive effects on the first and replacement approvals', () => {
    setup('companion-popover');
    function EarlyClick({ id }: { id: string }) {
      const mission = {
        ...snapshot,
        items: [{ ...snapshot.items[0], id, approvalId: id, title: id }],
      } as CompanionMissionSnapshot;
      // Click after the new row is committed, before the previous opening is cleared.
      useLayoutEffect(() => {
        screen.getByText(id).click();
      }, [id]);
      return <CompanionMicroPanel expanded snapshot={mission} onRestore={vi.fn()} />;
    }
    const { rerender } = render(<EarlyClick id="first" />);
    expect(screen.getByRole('button', { name: /first/ })).toHaveAttribute('aria-expanded', 'true');
    rerender(<EarlyClick id="second" />);
    expect(screen.getByRole('button', { name: /second/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: '细看' })).toBeEnabled();
  });

  it('restores Workbench from Inspect and surfaces a resolved voice failure', async () => {
    const api = setup('companion-popover');
    api.getMissionState.mockResolvedValue({
      ...snapshot,
      items: [{ ...snapshot.items[0], restoreMode: 'workbench' }],
    } as typeof snapshot);
    Object.assign(window.electronAPI, {
      voiceInput: { start: vi.fn(async () => ({ ok: false, error: 'Hermes voice error' })) },
    });
    render(<QuickApp />);
    fireEvent.click(await screen.findByText('允许操作'));
    const inspect = screen.getByRole('button', { name: '细看' });
    expect(screen.getByRole('button', { name: /允许操作/ })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    fireEvent.click(inspect);
    await waitFor(() =>
      expect(api.approvalAction).toHaveBeenCalledWith({
        action: 'inspect',
        itemId: 'approval:a',
        approvalId: 'a',
      })
    );
    expect(api.restoreMain).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '语音输入' }));
    expect(await screen.findByText(/语音输入失败/)).not.toHaveTextContent(/hermes/i);
  });

  it('routes to the standalone popover and relays approval actions', async () => {
    const api = setup('companion-popover');
    const { container } = render(<QuickApp />);
    await screen.findByText('允许操作');
    expect(screen.queryByRole('button', { name: 'Oria' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('允许操作'));
    fireEvent.click(screen.getByText('仅允许这次'));
    expect(api.approvalAction).toHaveBeenCalledWith({
      action: 'approve',
      itemId: 'approval:a',
      approvalId: 'a',
    });
    expect(container.textContent).not.toMatch(/Hermes|NewCC/i);
    expect(await screen.findByText('已允许这次 · 允许操作')).toBeInTheDocument();
  });
  it('shows the quiet-mode header and composer without a duplicate avatar', async () => {
    const api = setup('companion-popover');
    api.getMissionState.mockResolvedValue({
      ...snapshot,
      runningCount: 0,
      pendingApprovalCount: 0,
      items: [],
    });
    const { container } = render(<QuickApp />);
    const composer = await screen.findByRole('textbox', { name: '给 Oria 发消息' });
    const panel = container.querySelector('.companion-panel')!;
    expect(panel.querySelectorAll('.companion-header-portrait')).toHaveLength(1);
    expect(panel.firstElementChild).toHaveClass('companion-panel-header');
    expect(within(panel as HTMLElement).getByRole('button', { name: '免打扰' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(panel.lastElementChild).toHaveClass('companion-screen-hint');
    expect(panel.lastElementChild?.previousElementSibling).toHaveClass('companion-composer');
    expect(panel).not.toHaveTextContent('待命中');
    expect(panel.querySelector('.companion-header-portrait')).toBeInTheDocument();
    expect(composer).toBeInTheDocument();
  });
  it('shows permission and captured preview', async () => {
    const api = setup('companion-popover');
    api.screenLookup
      .mockResolvedValueOnce({ ok: false, needsPermission: true, privacyUrl: 'x' })
      .mockResolvedValueOnce({
        ok: true,
        title: '窗口',
        sourceId: '1',
        dataUrl: 'data:image/png;base64,abc',
      });
    render(<QuickApp />);
    fireEvent.click(await screen.findByRole('button', { name: '附带当前屏幕' }));
    await screen.findByText('打开系统设置');
    fireEvent.click(screen.getByRole('button', { name: '附带当前屏幕' }));
    expect(await screen.findByAltText('窗口')).toBeInTheDocument();
  });
  it('keeps the orb in place when the native window reports expansion', async () => {
    const api = setup();
    let layoutChanged:
      | ((state: {
          dock: { edge: 'left'; yRatio: number };
          expanded: boolean;
          verticalAlign: 'up';
          orbOffsetY: number;
        }) => void)
      | undefined;
    Object.assign(api, {
      onLayoutState: vi.fn((listener: typeof layoutChanged) => {
        layoutChanged = listener;
        return () => {};
      }),
    });
    const { container } = render(<QuickApp />);
    const orb = await screen.findByRole('button', { name: 'Oria' });
    fireEvent.click(orb);
    expect(api.setExpanded).toHaveBeenCalledWith(true);

    act(() =>
      layoutChanged?.({
        dock: { edge: 'left', yRatio: 0.5 },
        expanded: true,
        verticalAlign: 'up',
        orbOffsetY: 120,
      })
    );
    expect(screen.getByRole('button', { name: 'Oria' })).toBe(orb);
    expect(container.querySelector('.companion-stage')).not.toHaveStyle({ marginTop: '120px' });
    expect(container.querySelector('.companion-orb .companion-orb-vector svg')).toBeInTheDocument();
    expect(orb.querySelector('[data-object-companion="paper-boat"]')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '桌面伙伴' })).not.toBeInTheDocument();
  });
  it('aligns the popover with the native layout and dismisses only on backdrop clicks', async () => {
    const api = setup('companion-popover');
    Object.assign(api, {
      getLayoutState: vi.fn().mockResolvedValue({
        dock: { edge: 'left', yRatio: 0.8 },
        expanded: true,
        verticalAlign: 'up',
        orbOffsetY: 0,
      }),
    });
    const { container } = render(<QuickApp />);
    const backdrop = container.querySelector('main')!;
    await waitFor(() => expect(backdrop).toHaveAttribute('data-valign', 'up'));
    fireEvent.click(screen.getByRole('textbox', { name: '给 Oria 发消息' }));
    expect(api.setExpanded).not.toHaveBeenCalled();
    fireEvent.click(backdrop);
    expect(api.setExpanded).toHaveBeenCalledExactlyOnceWith(false);
  });
  it('shows the screen-context tooltip after 1200 ms and clears it on mouseleave and click', async () => {
    const api = setup('companion-popover');
    api.screenLookup.mockResolvedValue({
      ok: true,
      title: '窗口',
      sourceId: '1',
      dataUrl: 'data:image/png;base64,abc',
    });
    vi.useFakeTimers();
    render(<QuickApp />);
    await act(async () => {});
    const button = screen.getByRole('button', { name: '附带当前屏幕' });

    fireEvent.mouseEnter(button);
    act(() => vi.advanceTimersByTime(1199));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole('tooltip')).toHaveTextContent('截屏提问 · 先预览窗口或选择来源');
    fireEvent.mouseLeave(button);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    fireEvent.mouseEnter(button);
    act(() => vi.advanceTimersByTime(1200));
    await act(async () => fireEvent.click(button));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(screen.getByAltText('窗口')).toBeInTheDocument();
    expect(api.screenLookup).toHaveBeenCalledOnce();

    fireEvent.mouseLeave(button);
    fireEvent.mouseEnter(button);
    act(() => vi.advanceTimersByTime(1200));
    expect(screen.getByRole('tooltip')).toHaveTextContent('重选截图来源');
    fireEvent.mouseLeave(button);
    fireEvent.click(screen.getByRole('button', { name: '移除截图' }));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(screen.queryByAltText('窗口')).not.toBeInTheDocument();
    expect(api.screenLookup).toHaveBeenCalledOnce();
  });
  it('shows the screen-context tooltip immediately on keyboard focus', async () => {
    setup('companion-popover');
    render(<QuickApp />);
    await act(async () => {});
    const button = screen.getByRole('button', { name: '附带当前屏幕' });
    act(() => button.focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('截屏提问 · 先预览窗口或选择来源');
    act(() => button.blur());
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
  it('shows the screenshot-ask hint once and dismisses it for good', async () => {
    const api = setup('companion-popover');
    api.getMissionState.mockResolvedValue({
      ...snapshot,
      items: [],
      pendingApprovalCount: 0,
      runningCount: 0,
    });
    localStorage.removeItem('oria:companion:screen-hint-seen:v1');
    render(<QuickApp />);
    const hint = await screen.findByTestId('companion-screen-hint');
    expect(hint).toHaveTextContent('可拖入文件，或点左侧图标截屏提问');

    const button = screen.getByRole('button', { name: '附带当前屏幕' });
    act(() => button.focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('截屏提问 · 先预览窗口或选择来源');
    act(() => button.blur());
    fireEvent.click(
      within(screen.getByTestId('companion-screen-hint')).getByRole('button', { name: '知道了' })
    );
    expect(screen.queryByTestId('companion-screen-hint')).not.toBeInTheDocument();
    expect(localStorage.getItem('oria:companion:screen-hint-seen:v1')).toBe('true');
  });
  it('moves in real time and snaps without toggling after a drag', async () => {
    const api = setup();
    const movePosition = vi.fn().mockResolvedValue(undefined);
    Object.assign(api, { movePosition });
    api.snapToEdge.mockResolvedValue({ edge: 'right', yRatio: 0.7 } as never);
    const { container } = render(<QuickApp />);
    const orb = await screen.findByRole('button', { name: 'Oria' });
    fireEvent.pointerDown(orb, { button: 0, pointerId: 1, screenX: 10, screenY: 20 });
    fireEvent.pointerMove(orb, { pointerId: 1, screenX: 40, screenY: 50 });
    await waitFor(() => expect(movePosition).toHaveBeenCalled());
    fireEvent.pointerUp(orb, { pointerId: 1, screenX: 40, screenY: 50 });
    fireEvent.click(orb);
    expect(api.snapToEdge).toHaveBeenCalledWith({ x: window.screenX + 30, y: window.screenY + 30 });
    expect(container.querySelector('.companion-panel')).toBeNull();
    expect(api.setExpanded).not.toHaveBeenCalled();
  });
  it('sends a captured image with the message and exposes panel actions', async () => {
    const api = setup('companion-popover');
    const sendQuickMessageWithContext = vi.fn().mockResolvedValue(undefined);
    Object.assign(api, { sendQuickMessageWithContext });
    api.screenLookup.mockResolvedValue({
      ok: true,
      title: '窗口',
      sourceId: '1',
      dataUrl: 'data:image/png;base64,abc',
    } as never);
    render(<QuickApp />);
    fireEvent.click(await screen.findByRole('button', { name: '附带当前屏幕' }));
    await screen.findByAltText('窗口');
    expect(screen.queryByRole('button', { name: '收起' })).not.toBeInTheDocument();
    expect(screen.queryByText('回到主窗口')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '语音输入' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发送' })).toBeEnabled();
    expect(
      screen.getByAltText('窗口').compareDocumentPosition(screen.getByRole('textbox')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('给 Oria 发消息'), { target: { value: '看看' } });
    fireEvent.submit(screen.getByLabelText('给 Oria 发消息').closest('form')!);
    expect(screen.getByText('看看')).toBeInTheDocument();
    await waitFor(() =>
      expect(sendQuickMessageWithContext).toHaveBeenCalledWith({
        message: '看看',
        draftScope: JSON.stringify(['chief', null]),
        imageDataUrl: 'data:image/png;base64,abc',
        imageTitle: '窗口',
      })
    );
  });
  it('retains the paper boat through legacy snapshots, live tool calls and streamed replies', async () => {
    const api = setup();
    let publish!: (state: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      onMissionState: (cb: typeof publish) => {
        publish = cb;
        return () => {};
      },
    });
    const { container } = render(<QuickApp />);
    const stage = () => container.querySelector('[data-object-companion="paper-boat"]');
    await waitFor(() => expect(stage()).toBeInTheDocument());
    const svg = stage()?.querySelector('svg');
    for (const [status, pose] of [
      ['tool', 'act'],
      ['streaming', 'speak'],
      ['idle', 'rest'],
    ] as const) {
      act(() =>
        publish({
          ...snapshot,
          items: [],
          pendingApprovalCount: 0,
          runningCount: 0,
          chiefTurnState: { status },
        })
      );
      expect(stage()).toHaveAttribute('data-pose', pose);
      expect(stage()?.querySelector('svg')).toBe(svg);
    }
  });
  it('opens the native context menu from the orb', async () => {
    const api = setup();
    const showContextMenu = vi.fn();
    Object.assign(api, { showContextMenu });
    render(<QuickApp />);
    fireEvent.contextMenu(await screen.findByRole('button', { name: 'Oria' }));
    expect(showContextMenu).toHaveBeenCalledOnce();
  });
  it('renders Markdown in a streamed reply and cancels the pending turn', async () => {
    const api = setup('companion-popover');
    const cancelQuickMessage = vi.fn().mockResolvedValue(true);
    let turn!: (state: CompanionTurnState) => void;
    Object.assign(api, {
      sendQuickMessageWithContext: vi.fn().mockResolvedValue(undefined),
      cancelQuickMessage,
      onTurnStatus: (callback: typeof turn) => {
        turn = callback;
        return () => {};
      },
    });
    let delta: ((event: { accumulated: string }) => void) | undefined;
    vi.stubGlobal('electronAPI', {
      companion: api,
      agent: {
        onDelta: (cb: typeof delta) => {
          delta = cb;
          return () => {};
        },
        onFinish: () => () => {},
        onError: () => () => {},
      },
    });
    const { container } = render(<QuickApp />);
    await screen.findByText('允许操作');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '看一下' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    act(() => {
      turn({ status: 'streaming' });
      delta?.({
        accumulated: [
          '**正在处理** *稍等* `code`',
          '- [Safe](https://example.com/)',
          '* [Unsafe](javascript:alert)',
          '1. One',
          '2. Two',
          '```html',
          '<img src=x onerror=alert(1)>',
          '```',
          '<think>hidden reasoning</think>',
          'MEDIA:/tmp/private.png',
          'ORIA_GROUP_PROGRESS {"tools":[]}',
          '```oria-task-draft',
          '{"private":"hidden draft"}',
          '```',
        ].join('\n'),
      });
    });
    expect(screen.getByText('正在处理').tagName).toBe('STRONG');
    expect(screen.getByText('稍等').tagName).toBe('EM');
    expect(screen.getByText('code').tagName).toBe('CODE');
    expect(screen.getByRole('link', { name: 'Safe' })).toHaveAttribute(
      'href',
      'https://example.com/'
    );
    expect(screen.queryByRole('link', { name: 'Unsafe' })).toBeNull();
    expect(container.querySelectorAll('.companion-markdown li')).toHaveLength(4);
    expect(container.querySelector('.companion-markdown pre code')).toHaveTextContent(
      '<img src=x onerror=alert(1)>'
    );
    expect(container.querySelector('.companion-markdown img')).toBeNull();
    expect(screen.getByText('草稿 · 在主窗口查看')).toBeInTheDocument();
    expect(
      screen.queryByText(/hidden reasoning|MEDIA:|ORIA_GROUP_PROGRESS|hidden draft/)
    ).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '停止生成' }));
      turn({ status: 'idle' });
    });
    expect(cancelQuickMessage).toHaveBeenCalledOnce();
    expect(screen.queryByText('看一下')).toBeNull();
    expect(screen.queryByText('正在处理')).toBeNull();
    expect(screen.getByRole('button', { name: '免持语音对话' })).toBeInTheDocument();
  });
  it('restores on double click', async () => {
    const api = setup();
    render(<QuickApp />);
    const orb = await screen.findByRole('button', { name: 'Oria' });
    fireEvent.click(orb, { detail: 1 });
    fireEvent.click(orb, { detail: 2 });
    fireEvent.doubleClick(orb, { detail: 2 });
    expect(api.setExpanded).toHaveBeenCalledExactlyOnceWith(true);
    expect(orb).not.toHaveClass('is-entering');
    expect(api.restoreMain).toHaveBeenCalled();
  });
  it('uses the orbital mark in classic quick entry', () => {
    window.history.replaceState({}, '', '/');
    const { container } = render(<QuickApp />);
    expect(screen.getByLabelText('Oria').tagName.toLowerCase()).toBe('svg');
    expect(container.querySelector('ellipse')).toBeTruthy();
    expect(container.querySelector('path')).toBeNull();
  });
  it('opens the header target switcher and selects a Bot or Group', async () => {
    const api = setup('companion-popover');
    const selectTarget = vi.fn().mockResolvedValue(true);
    let publish!: (value: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      selectTarget,
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
    });
    render(<QuickApp />);
    act(() => publish({ ...snapshot, items: [], targets, activeTargetId: 'chief' }));
    const trigger = screen.getByRole('button', { name: /切换对话对象/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);

    const listbox = screen.getByRole('listbox');
    expect(within(listbox).getAllByRole('option')).toHaveLength(3);
    expect(within(listbox).getByRole('group', { name: '主助手' })).toBeInTheDocument();
    expect(within(listbox).getByRole('group', { name: '机器人' })).toBeInTheDocument();
    expect(within(listbox).getByRole('group', { name: '群聊' })).toBeInTheDocument();
    expect(within(listbox).getByRole('option', { name: /产品群/ })).toHaveAttribute(
      'aria-selected',
      'false'
    );

    fireEvent.click(within(listbox).getByRole('option', { name: /产品群/ }));
    expect(selectTarget).toHaveBeenCalledWith({ kind: 'group', roomId: 'room-1' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
  it('closes the target switcher on Escape', async () => {
    const api = setup('companion-popover');
    let publish!: (value: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
    });
    render(<QuickApp />);
    act(() => publish({ ...snapshot, items: [], targets, activeTargetId: 'chief' }));
    fireEvent.click(screen.getByRole('button', { name: /切换对话对象/ }));
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('button', { name: /切换对话对象/ })).toHaveFocus();
  });
  it('navigates the target switcher by keyboard and selects with Enter', async () => {
    const api = setup('companion-popover');
    const selectTarget = vi.fn().mockResolvedValue(true);
    let publish!: (value: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      selectTarget,
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
    });
    render(<QuickApp />);
    act(() => publish({ ...snapshot, items: [], targets, activeTargetId: 'chief' }));
    fireEvent.click(screen.getByRole('button', { name: /切换对话对象/ }));
    const listbox = screen.getByRole('listbox');
    const optionAt = (index: number) => within(listbox).getAllByRole('option')[index];
    expect(listbox).toHaveFocus();
    expect(optionAt(0)).toHaveAttribute('data-highlighted', 'true');
    expect(optionAt(0)).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    expect(optionAt(1)).toHaveAttribute('data-highlighted', 'true');
    expect(optionAt(0)).not.toHaveAttribute('data-highlighted');
    expect(listbox).toHaveAttribute('aria-activedescendant', optionAt(1).id);

    fireEvent.keyDown(listbox, { key: 'ArrowUp' });
    fireEvent.keyDown(listbox, { key: 'ArrowUp' });
    expect(optionAt(2)).toHaveAttribute('data-highlighted', 'true');
    fireEvent.keyDown(listbox, { key: 'Home' });
    expect(optionAt(0)).toHaveAttribute('data-highlighted', 'true');
    fireEvent.keyDown(listbox, { key: 'End' });
    expect(optionAt(2)).toHaveAttribute('data-highlighted', 'true');

    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(selectTarget).toHaveBeenCalledExactlyOnceWith({ kind: 'group', roomId: 'room-1' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('button', { name: /切换对话对象/ })).toHaveFocus();
  });
  it.each([
    ['resolves false', () => vi.fn().mockResolvedValue(false)],
    ['rejects', () => vi.fn().mockRejectedValue(new Error('switch failed'))],
  ])('rolls back an optimistic target switch that %s', async (_case, makeSelectTarget) => {
    const api = setup('companion-popover');
    const selectTarget = makeSelectTarget();
    let publish!: (value: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      selectTarget,
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
    });
    render(<QuickApp />);
    act(() => publish({ ...snapshot, items: [], targets, activeTargetId: 'chief' }));
    fireEvent.click(screen.getByRole('button', { name: /切换对话对象/ }));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: /产品群/ }));

    expect(await screen.findByText('切换失败，已恢复原对话对象')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /切换对话对象 · Oria/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /产品群/ })).toBeNull();
  });
  it('renders the peek edge light-arc only while half-hidden and not hovered', async () => {
    const api = setup();
    type Layout = {
      dock: { edge: 'left' | 'right'; yRatio: number; halfHidden: boolean };
      expanded: boolean;
      verticalAlign: 'up' | 'down';
      orbOffsetY: number;
    };
    const listeners: ((state: Layout) => void)[] = [];
    Object.assign(api, {
      onLayoutState: vi.fn((listener: (state: Layout) => void) => {
        listeners.push(listener);
        return () => {};
      }),
    });
    const { container } = render(<QuickApp />);
    const orb = await screen.findByRole('button', { name: 'Oria' });
    const stage = container.querySelector('.companion-stage')!;
    expect(container.querySelector('.companion-peek-arc')).toBeNull();

    act(() =>
      listeners.forEach((listener) =>
        listener({
          dock: { edge: 'right', yRatio: 0.7, halfHidden: true },
          expanded: false,
          verticalAlign: 'down',
          orbOffsetY: 0,
        })
      )
    );
    // The docked (right) side is recessed off-screen, so the visible edge is the left one.
    expect(stage).toHaveAttribute('data-half-hidden', 'true');
    expect(stage).toHaveAttribute('data-peek-edge', 'left');
    expect(container.querySelector('.companion-peek-arc')).toBeInTheDocument();

    fireEvent.pointerOver(orb);
    expect(container.querySelector('.companion-peek-arc')).toBeNull();
    expect(orb).toHaveClass('is-peek-wake');

    fireEvent.pointerOut(orb);
    expect(container.querySelector('.companion-peek-arc')).toBeInTheDocument();
    expect(orb).not.toHaveClass('is-peek-wake');
  });
  it('sends to the active target and labels group replies by sender', async () => {
    const api = setup('companion-popover');
    const send = vi.fn().mockResolvedValue(undefined);
    let publish!: (value: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      sendQuickMessageWithContext: send,
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
    });
    render(<QuickApp />);
    act(() =>
      publish({
        ...snapshot,
        items: [],
        targets,
        activeTargetId: 'group:room-1',
        activeTargetConversation: [
          { id: 'g1', role: 'assistant', text: '已收到', senderName: '研究助手' },
        ],
        activeTargetTurnState: { status: 'idle' },
      })
    );
    expect(screen.getByText('研究助手')).toBeInTheDocument();
    expect(screen.getByText('已收到')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '附带当前屏幕' })).toBeDisabled();

    const composer = screen.getByRole('textbox', { name: '给 产品群 发消息' });
    fireEvent.change(composer, { target: { value: '大家好' } });
    fireEvent.submit(composer.closest('form')!);
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        message: '大家好',
        draftScope: JSON.stringify(['group:room-1', null]),
        target: { kind: 'group', roomId: 'room-1' },
      })
    );
  });
  it("uses the saved object and the chief's paper boat in the desktop target switcher", async () => {
    const api = setup('companion-popover');
    let publish!: (value: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
    });
    render(<QuickApp />);
    const cup = { ...snapshot.chiefBotAppearance, silhouette: 'desk-cup' };
    act(() =>
      publish({
        ...snapshot,
        items: [],
        targets: [targets[0], { ...targets[1], appearance: cup }, targets[2]],
        activeTargetId: 'chief',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: /切换对话对象/ }));

    const listbox = screen.getByRole('listbox');
    expect(listbox.querySelector('img.companion-target-avatar')).toBeNull();
    const avatars = [...listbox.querySelectorAll('.companion-target-avatar')];
    expect(avatars).toHaveLength(3);
    expect(avatars[0].querySelector('[data-object-companion="paper-boat"]')).toBeInTheDocument();
    expect(avatars[1].querySelector('[data-object-companion="desk-cup"]')).toBeInTheDocument();
    expect(avatars.at(-1)).toHaveClass('is-group');
  });
  it.each(['companion', 'companion-popover'] as const)(
    'updates the group portraits and theme in %s',
    async (mode) => {
      const api = setup(mode);
      let publish!: (value: CompanionMissionSnapshot) => void;
      Object.assign(api, {
        onMissionState: (cb: typeof publish) => {
          publish = cb;
          return () => {};
        },
      });
      const { container } = render(<QuickApp />);
      const group = {
        ...targets[2],
        memberTargetIds: ['chief', 'bot:research'],
        memberSilhouettes: ['saturn', 'desk-cup'],
      };
      const updated: CompanionMissionSnapshot = {
        ...snapshot,
        activeTargetId: group.id,
        targets: [
          targets[0],
          { ...targets[1], appearance: { ...snapshot.chiefBotAppearance, silhouette: 'desk-cup' } },
          group,
        ],
        theme: {
          brandTheme: 'atelier',
          accentPreset: 'ocean',
          textContrast: 'soft',
          surfaceMaterial: 'crystalline',
          reduceMotion: true,
        },
      };
      act(() => publish(updated));
      const stack = () => container.querySelector('.companion-group-stack')!;
      expect(stack().querySelector('[data-object-companion="paper-boat"]')).toBeInTheDocument();
      expect(stack().querySelector('[data-object-companion="desk-cup"]')).toBeInTheDocument();
      expect(document.documentElement).toHaveAttribute('data-brand-theme', 'atelier');
      expect(document.documentElement).toHaveAttribute('data-surface-material', 'crystalline');
      expect(document.documentElement).toHaveClass('reduce-motion');
      const photo = 'data:image/png;base64,YQ==';
      act(() =>
        publish({
          ...updated,
          targets: [
            targets[0],
            { ...targets[1], appearance: { ...snapshot.chiefBotAppearance, photoDataUrl: photo } },
            group,
          ],
          theme: {
            brandTheme: 'lunar',
            accentPreset: 'amber',
            textContrast: 'high',
            surfaceMaterial: 'matte',
          },
        })
      );
      expect(stack().querySelector('img')).toHaveAttribute('src', photo);
      expect(document.documentElement).toHaveAttribute('data-brand-theme', 'lunar');
      expect(document.documentElement).toHaveAttribute('data-accent-preset', 'amber');
      expect(document.documentElement).toHaveAttribute('data-text-contrast', 'high');
      expect(document.documentElement).toHaveAttribute('data-surface-material', 'matte');
      expect(document.documentElement).not.toHaveClass('reduce-motion');
    }
  );
  it('offers a floating scroll-to-bottom button once the user scrolls up', async () => {
    const api = setup('companion-popover');
    let publish!: (value: CompanionMissionSnapshot) => void;
    Object.assign(api, {
      onMissionState: (callback: typeof publish) => {
        publish = callback;
        return () => {};
      },
    });
    const { container } = render(<QuickApp />);
    act(() =>
      publish({
        ...snapshot,
        items: [],
        chiefConversation: [{ id: 'a', role: 'assistant', text: '第一条回复' }],
        chiefTurnState: { status: 'idle' },
      })
    );
    const scroller = container.querySelector<HTMLElement>('.companion-conversation')!;
    Object.defineProperties(scroller, {
      scrollHeight: { value: 400 },
      clientHeight: { value: 120 },
    });
    expect(screen.queryByRole('button', { name: '回到底部' })).toBeNull();

    scroller.scrollTop = 10;
    fireEvent.scroll(scroller);
    const button = screen.getByRole('button', { name: '回到底部' });
    const scrollTo = vi.fn();
    scroller.scrollTo = scrollTo;
    fireEvent.click(button);

    expect(scrollTo).toHaveBeenCalledWith({ top: 400, behavior: 'smooth' });
    expect(screen.queryByRole('button', { name: '回到底部' })).toBeNull();
  });
  it('stages an orb drop for the micro panel and expands the popover', async () => {
    const api = setup();
    let pending: unknown;
    let onLayout: ((layout: { expanded: boolean }) => void) | undefined;
    Object.assign(api, {
      stageDrop: async (drop: unknown) => {
        pending = drop;
        return true;
      },
      takeDrop: async () => {
        const drop = pending;
        pending = null;
        return drop;
      },
      onLayoutState: (listener: typeof onLayout) => {
        onLayout = listener;
        return () => {};
      },
    });
    api.setExpanded.mockImplementation(async () => onLayout?.({ expanded: true }));
    render(
      <>
        <QuickApp />
        <CompanionMicroPanel snapshot={null} onRestore={vi.fn()} />
      </>
    );
    const orb = await screen.findByRole('button', { name: 'Oria' });
    const file = Object.assign(new File(['zip'], 'notes.zip', { type: 'application/zip' }), {
      path: '/tmp/notes.zip',
    });
    fireEvent.drop(orb, { dataTransfer: { files: [file], getData: () => '' } });

    await waitFor(() => expect(api.setExpanded).toHaveBeenCalledWith(true));
    expect(await screen.findByTestId('companion-file-chip')).toHaveTextContent('/tmp/notes.zip');
    expect(localStorage.getItem('oria:companion:pending-drop')).toBeNull();
  });

  const renderPanel = () => render(<CompanionMicroPanel snapshot={null} onRestore={vi.fn()} />);

  it('shows the hands-free voice primary button while idle, empty and unfocused', () => {
    vi.stubGlobal('electronAPI', { voiceInput: { start: vi.fn(), stop: vi.fn() } });
    const { container } = renderPanel();
    const primary = screen.getByRole('button', { name: '免持语音对话' });
    expect(primary).toHaveAttribute('data-companion-primary-state', 'voice');
    expect(primary).toBeEnabled();
    expect(container.querySelector('.lucide-audio-lines')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull();
  });

  it('flips the primary button to Send on composer focus and back to voice on blur', () => {
    vi.stubGlobal('electronAPI', { voiceInput: { start: vi.fn(), stop: vi.fn() } });
    renderPanel();
    const composer = screen.getByRole('textbox');
    act(() => composer.focus());
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled();
    fireEvent.change(composer, { target: { value: '你好' } });
    expect(screen.getByRole('button', { name: '发送' })).toBeEnabled();
    act(() => composer.blur());
    expect(screen.getByRole('button', { name: '发送' })).toBeEnabled();
    fireEvent.change(composer, { target: { value: '' } });
    expect(screen.getByRole('button', { name: '免持语音对话' })).toBeInTheDocument();
  });

  it('starts hands-free voice capture and auto-submits the transcript', async () => {
    const sendQuickMessageWithContext = vi.fn().mockResolvedValue(undefined);
    const start = vi.fn().mockResolvedValue({ ok: true, transcript: '播报今天的日程' });
    vi.stubGlobal('electronAPI', {
      companion: { sendQuickMessageWithContext },
      voiceInput: { start, stop: vi.fn() },
    });
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: '免持语音对话' }));
    expect(start).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(sendQuickMessageWithContext).toHaveBeenCalledWith({
        message: '播报今天的日程',
        draftScope: JSON.stringify(['chief', null]),
      })
    );
    expect(await screen.findByText('播报今天的日程')).toBeInTheDocument();
  });

  it.each(['stop twice', 'stop failure', 'unmount', 'switch'] as const)(
    'keeps hands-free voice scoped to one capture on %s',
    async (action) => {
      const sendQuickMessageWithContext = vi.fn(async () => {});
      let finish!: (value: { ok: true; transcript: string }) => void;
      const start = vi.fn(() => new Promise((done) => (finish = done)));
      const stop = vi.fn(async () => {
        if (action === 'stop failure') throw new Error('Stop failed');
      });
      const cancel = vi.fn(async () => {});
      vi.stubGlobal('electronAPI', {
        companion: { sendQuickMessageWithContext },
        voiceInput: { start, stop, cancel },
      });
      const view = renderPanel();
      const primary = screen.getByRole('button', { name: '免持语音对话' });
      fireEvent.click(primary);
      if (action === 'unmount') view.unmount();
      else if (action === 'switch') {
        view.rerender(
          <CompanionMicroPanel
            snapshot={
              { ...snapshot, targets, activeTargetId: 'bot:research' } as CompanionMissionSnapshot
            }
            onRestore={vi.fn()}
          />
        );
      } else {
        await act(async () => void fireEvent.click(primary));
        if (action === 'stop twice') fireEvent.click(primary);
        expect(stop).toHaveBeenCalledOnce();
      }
      expect(start).toHaveBeenCalledOnce();
      await act(async () => finish({ ok: true, transcript: '最后一句' }));
      if (action === 'stop twice') {
        expect(cancel).not.toHaveBeenCalled();
        expect(sendQuickMessageWithContext).toHaveBeenCalledExactlyOnceWith({
          message: '最后一句',
          draftScope: JSON.stringify(['chief', null]),
        });
      } else {
        expect(cancel).toHaveBeenCalledOnce();
        expect(sendQuickMessageWithContext).not.toHaveBeenCalled();
        if (action !== 'unmount') expect(screen.getByRole('textbox')).toHaveValue('');
        if (action === 'stop failure') expect(screen.getByText(/语音输入失败/)).toBeInTheDocument();
      }
    }
  );

  it('cancels hands-free auto-submit when the user focuses or types in the draft', async () => {
    const sendQuickMessageWithContext = vi.fn().mockResolvedValue(undefined);
    let finish!: (value: { ok: true; transcript: string }) => void;
    const stop = vi.fn();
    vi.stubGlobal('electronAPI', {
      companion: { sendQuickMessageWithContext },
      voiceInput: {
        start: vi.fn(() => new Promise((resolve) => (finish = resolve))),
        stop,
      },
    });
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: '免持语音对话' }));
    act(() => screen.getByRole('textbox').focus());
    expect(stop).toHaveBeenCalledOnce();
    await act(async () => finish({ ok: true, transcript: '不该自动发送' }));
    expect(sendQuickMessageWithContext).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('不该自动发送');
  });
});
