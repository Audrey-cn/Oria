import { botStreamMotionState } from '../../src/modules/bot-shell/model/botMotion';
import { BotLiveStatusStrip } from '../../src/modules/bot-shell/components/BotLiveStatusStrip';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BotConversationPane,
  botComposerDrafts,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import { BotGroupConversationPane } from '../../src/modules/bot-shell/components/BotGroupConversationPane';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';
import type { BotGroupEvent, BotGroupRoom } from '../../src/modules/bot-shell/model/groupTypes';
import { emptyBotInteractiveRuntime } from '../../src/modules/bot-shell/model/botInteractiveCards';
import {
  persistBotRuntimeInteractive,
  readBotRuntimePersistence,
  resetBotRuntimePersistence,
} from '../../src/modules/bot-shell/model/botRuntimePersistence';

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
const room: BotGroupRoom = {
  room_id: 'room-a',
  name: 'Studio',
  authority_gateway_id: 'gateway',
  authority_epoch: 1,
  revision: 1,
  created_at: 1,
  updated_at: 1,
  members: [
    { member_id: 'ada', profile: 'default', handle: 'ada', display_name: 'Ada' },
    { member_id: 'linus', profile: 'linus', handle: 'linus', display_name: 'Linus' },
  ],
};
function groupController(patch: Partial<BotGroupsController> = {}): BotGroupsController {
  return {
    available: true,
    groups: [room],
    activeGroupId: room.room_id,
    activeGroup: room,
    state: {
      room,
      context: { purpose: 'Build', notes: '', routing: 'lead', lead_member_id: 'ada' },
      driver_status: {
        running: true,
        working: false,
        blocked: false,
        counts: {},
        pending_actions: [],
        member_activity: [],
        peer_routes: [],
      },
    },
    events: [],
    loading: false,
    creating: false,
    sending: false,
    busy: false,
    error: null,
    selectGroup: vi.fn(),
    refresh: vi.fn(async () => {}),
    createGroupRoom: vi.fn(async () => true),
    sendMessage: vi.fn(async () => true),
    stopRoom: vi.fn(async () => true),
    retryTask: vi.fn(async () => true),
    discardTask: vi.fn(async () => true),
    approveTask: vi.fn(async () => true),
    renameRoom: vi.fn(async () => true),
    updateContext: vi.fn(async () => true),
    disbandRoom: vi.fn(async () => true),
    ...patch,
  };
}
function event(
  kind: string,
  payload: BotGroupEvent['payload'],
  seq: number,
  actorId = 'ada'
): BotGroupEvent {
  return {
    room_id: room.room_id,
    seq,
    event_id: `e${seq}`,
    kind,
    payload,
    actor: { kind: 'member', id: actorId },
    created_at: 1700000000 + seq,
  };
}

const respond = vi.fn(async (_input: unknown) => {});
beforeEach(() => {
  botComposerDrafts.clear();
  resetBotRuntimePersistence();
  respond.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore: { respond } },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function prompt(choices: string[], multi = false, requestId = 'clarify-1') {
  persistBotRuntimeInteractive('alpha-session', {
    ...emptyBotInteractiveRuntime(),
    pendingPrompt: {
      kind: 'clarify',
      sessionId: 'alpha-session',
      requestId,
      payload: { question: 'Which environment?', choices, multi_select: multi },
    },
  });
}
function promptCard() {
  return within(screen.getByRole('region', { name: 'Clarification needed' }));
}

describe('Bot transcript refresh', () => {
  it('keeps the same last reply in place when full history replaces a warm window', () => {
    const c = controller('warm-reading');
    const last = { id: 'last', role: 'assistant' as const, text: 'Latest reply' };
    const warm = { ...c, activeHistoryPrefetched: true, thread: { ...c.thread, messages: [last] } };
    const view = render(<BotConversationPane language="en" controller={warm} />);
    const log = screen.getByRole('log');
    Object.defineProperties(log, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    const scrollIntoView = vi.fn();
    Object.defineProperty(log.firstElementChild!.lastElementChild!, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    view.rerender(
      <BotConversationPane
        language="en"
        controller={{
          ...c,
          thread: { ...c.thread, messages: [{ id: 'first', role: 'user', text: 'Earlier' }, last] },
        }}
      />
    );
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(log.scrollTop).toBe(2000);
  });

  it('shows starter prompts only after the owning history confirms an empty session', () => {
    const c = controller('empty-warm-page');
    const view = render(
      <BotConversationPane language="en" controller={{ ...c, activeHistoryPrefetched: true }} />
    );
    expect(screen.queryByText('Start a conversation')).toBeNull();
    view.rerender(
      <BotConversationPane
        language="en"
        controller={{ ...c, thread: { ...c.thread, loaded: false, error: 'Read failed' } }}
      />
    );
    expect(screen.getByText('Read failed')).toBeTruthy();
    expect(screen.queryByText('Start a conversation')).toBeNull();
    view.rerender(<BotConversationPane language="en" controller={c} />);
    expect(screen.getByText('Start a conversation')).toBeTruthy();
  });

  it.each([true, false])(
    'anchors the visible turn during prefetch with stable row IDs = %s',
    (stableRows) => {
      const c = controller('warm-scrolled-away');
      const last = { id: 'history:0', role: 'assistant' as const, text: 'Read this turn' };
      const warm = {
        ...c,
        activeHistoryPrefetched: true,
        thread: { ...c.thread, messages: [last] },
      };
      const view = render(<BotConversationPane language="en" controller={warm} />);
      const log = screen.getByRole('log');
      let height = 1000;
      let turnTop = -20;
      Object.defineProperties(log, {
        scrollHeight: { get: () => height },
        clientHeight: { value: 200 },
      });
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element
      ) {
        const isAnchor = this.matches('.bot-turn') && this.textContent?.includes('Read this turn');
        return (
          isAnchor ? { top: turnTop, bottom: turnTop + 160 } : { top: 0, bottom: 0 }
        ) as DOMRect;
      });
      fireEvent.scroll(log, { target: { scrollTop: 440 } });
      height = 1900;
      // 690px was prepended, and 210px arrived below the visible turn.
      turnTop += 690;
      view.rerender(
        <BotConversationPane
          language="en"
          controller={{
            ...c,
            thread: {
              ...c.thread,
              messages: [
                { id: stableRows ? 'earlier' : 'history:0', role: 'user', text: 'Early prompt' },
                { ...last, id: stableRows ? last.id : 'history:1' },
                { id: 'later', role: 'user', text: 'Later prompt' },
              ],
            },
          }}
        />
      );
      expect(log.scrollTop).toBe(1130);
    }
  );

  it('announces slow history while keeping fast loads and cached messages free of loading rows', () => {
    vi.useFakeTimers();
    try {
      const c = controller('slow-direct');
      const view = render(
        <BotConversationPane
          language="en"
          controller={{
            ...c,
            thread: { ...c.thread, loaded: false, loading: true },
          }}
        />
      );
      const log = screen.getByRole('log');
      expect(log.getAttribute('aria-busy')).toBe('true');
      expect(within(log).queryByText('Loading conversation…')).toBeNull();
      act(() => vi.advanceTimersByTime(400));
      expect(within(log).getByText('Loading conversation…')).toBeTruthy();
      view.rerender(
        <BotConversationPane
          language="en"
          controller={{
            ...c,
            activeHistoryPrefetched: true,
            thread: {
              ...c.thread,
              messages: [{ id: 'restored', role: 'assistant', text: 'Cached tail' }],
            },
          }}
        />
      );
      expect(within(log).getByText('Cached tail')).toBeTruthy();
      expect(within(log).queryByText('Loading conversation…')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

// These tests catch missing direct bridge submission, wrong answer encoding and duplicate sends.
describe('in-place clarify choices', () => {
  it('submits a single selection to the owning request and never redirects to Workbench', async () => {
    prompt(['Staging', 'Production']);
    const inspect = vi.fn();
    const c = controller('alpha');
    render(<BotConversationPane language="en" controller={c} onInspectInWorkbench={inspect} />);
    const card = promptCard();
    expect(card.queryByRole('button', { name: 'Respond in Workbench' })).toBeNull();
    fireEvent.click(card.getByRole('radio', { name: /Staging/ }));
    fireEvent.click(card.getByRole('button', { name: 'Confirm answer' }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith({
        kind: 'clarify',
        sessionId: 'alpha-session',
        requestId: 'clarify-1',
        answer: 'Staging',
      })
    );
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Clarification needed' })).toBeNull()
    );
    expect(readBotRuntimePersistence()['alpha-session'].interactiveState.pendingPrompt).toBeNull();
    expect(inspect).not.toHaveBeenCalled();
    expect(c.sendPrompt).not.toHaveBeenCalled();
  });
  it('confirms multiple choices as a JSON array, including optional custom text', async () => {
    prompt(['Staging', 'Production', 'Development'], true);
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    const card = promptCard();
    expect(
      (card.getByRole('button', { name: 'Confirm answer' }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(card.getByRole('checkbox', { name: /Staging/ }));
    fireEvent.click(card.getByRole('checkbox', { name: /Development/ }));
    fireEvent.change(card.getByRole('textbox', { name: 'Custom answer (optional)' }), {
      target: { value: 'Sandbox' },
    });
    expect(respond).not.toHaveBeenCalled();
    fireEvent.click(card.getByRole('button', { name: 'Confirm answer' }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(
        expect.objectContaining({ answer: '["Staging","Development","Sandbox"]' })
      )
    );
  });
  it('keeps a failed answer available for retry and blocks duplicate submissions', async () => {
    prompt(['Staging', 'Production']);
    let reject!: (error: Error) => void;
    respond.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        })
    );
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    fireEvent.click(promptCard().getByRole('radio', { name: /Staging/ }));
    const button = promptCard().getByRole('button', { name: 'Confirm answer' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(respond).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error('Try again')));
    expect(screen.getByRole('alert').textContent).toContain('Try again');
    fireEvent.click(promptCard().getByRole('button', { name: 'Confirm answer' }));
    await waitFor(() => expect(respond).toHaveBeenCalledTimes(2));
  });
  it('keeps the Workbench fallback when no structured options exist', () => {
    prompt([]);
    const inspect = vi.fn();
    render(
      <BotConversationPane
        language="en"
        controller={controller('alpha')}
        onInspectInWorkbench={inspect}
      />
    );
    fireEvent.click(promptCard().getByRole('button', { name: 'Respond in Workbench' }));
    expect(inspect).toHaveBeenCalledWith('alpha-session');
  });
  it('resets choices for the next request without clearing a newer pending prompt', async () => {
    prompt(['Staging', 'Production']);
    let resolve!: () => void;
    respond.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        })
    );
    const c = controller('alpha');
    const view = render(<BotConversationPane language="en" controller={c} />);
    fireEvent.click(promptCard().getByRole('radio', { name: /Staging/ }));
    fireEvent.click(promptCard().getByRole('button', { name: 'Confirm answer' }));
    prompt(['EU', 'US'], false, 'clarify-2');
    view.rerender(<BotConversationPane language="en" controller={c} />);
    await act(async () => resolve());
    expect(
      readBotRuntimePersistence()['alpha-session'].interactiveState.pendingPrompt?.requestId
    ).toBe('clarify-2');
    expect((promptCard().getByRole('radio', { name: /EU/ }) as HTMLInputElement).checked).toBe(
      false
    );
  });
});

describe('empty conversation starters', () => {
  it.each([
    ['en', 'Summarize today’s priorities'],
    ['zh', '帮我总结今天的重点'],
  ] as const)('fills the %s composer from a starter chip', (language, label) => {
    const c = controller('alpha');
    render(<BotConversationPane language={language} controller={c} />);
    const starters = screen.getByRole('group', {
      name: language === 'zh' ? '试试这样问' : 'Try a prompt',
    });
    expect(within(starters).getAllByRole('button')).toHaveLength(3);
    fireEvent.click(within(starters).getByRole('button', { name: label }));
    const input = screen.getByRole('textbox', {
      name: language === 'zh' ? '消息' : 'Message',
    }) as HTMLTextAreaElement;
    expect(input.value).toBe(label);
    expect(document.activeElement).toBe(input);
  });
});

// Local calendar dates avoid depending on the test runner's time zone.
const stamp = (day: number, time: string) => new Date(`2026-11-${day}T${time}:00`).toISOString();
describe('conversation calendar and time grouping', () => {
  beforeEach(() =>
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-11-30T14:00:00').getTime())
  );
  it.each([
    ['en', 'Today', 'Yesterday', 'Nov 28'],
    ['zh', '今天', '昨天', '11月28日'],
  ] as const)(
    'separates %s days and groups only nearby messages from the same sender',
    (language, today, yesterday, older) => {
      const c = controller('alpha');
      c.thread.messages = (
        [
          { id: '0', role: 'assistant', text: 'Older', timestamp: stamp(28, '09:00') },
          { id: '1', role: 'assistant', text: 'Yesterday', timestamp: stamp(29, '23:59') },
          { id: '2', role: 'assistant', text: 'Midnight', timestamp: stamp(30, '00:01') },
          { id: '3', role: 'assistant', text: 'Grouped', timestamp: stamp(30, '00:02') },
          { id: '4', role: 'assistant', text: 'Later', timestamp: stamp(30, '00:07') },
          { id: '5', role: 'user', text: 'User', timestamp: stamp(30, '00:08') },
        ] satisfies typeof c.thread.messages
      ).map((message, index) => ({
        ...message,
        turnId: String(index),
      }));
      const { container } = render(<BotConversationPane language={language} controller={c} />);
      expect(
        Array.from(
          container.querySelectorAll('[data-bot-date-separator]'),
          (node) => node.textContent
        )
      ).toEqual([older, yesterday, today]);
      expect(
        Array.from(container.querySelectorAll('[data-bot-time-gap] time'), (time) => [
          time.textContent,
          time.getAttribute('title'),
        ])
      ).toEqual([['00:07', '00:07']]);
      const turns = container.querySelectorAll('.bot-turn');
      const timestamps = Array.from(turns, (turn) => {
        const time = turn.querySelector('[data-message-time-outside]');
        return [
          time?.textContent,
          time?.getAttribute('title'),
          turn.getAttribute('data-grouped'),
          time?.getAttribute('data-group-tail'),
        ];
      });
      expect(timestamps).toEqual([
        [language === 'zh' ? '2天前' : '2d', '09:00', 'false', 'true'],
        [language === 'zh' ? '14小时前' : '14h', '23:59', 'false', 'true'],
        [language === 'zh' ? '13小时前' : '13h', '00:01', 'false', 'false'],
        [language === 'zh' ? '13小时前' : '13h', '00:02', 'true', 'true'],
        [language === 'zh' ? '13小时前' : '13h', '00:07', 'false', 'true'],
        [language === 'zh' ? '13小时前' : '13h', '00:08', 'false', 'true'],
      ]);
    }
  );
  it('uses member identity and skips invisible tool events when grouping group message times', () => {
    const events = [
      event('message.member', { text: 'Ada one', member_id: 'ada' }, 1),
      event('tool.start', { name: 'search' }, 2),
      event('message.member', { text: 'Ada two', member_id: 'ada' }, 3),
      event('message.member', { text: 'Linus', member_id: 'linus' }, 4, 'linus'),
      event('message.user', { text: 'User' }, 5, 'user'),
    ];
    events.forEach((entry, index) => {
      entry.created_at = new Date(`2026-11-30T10:0${index}:00`).getTime() / 1000;
    });
    const { container } = render(
      <BotGroupConversationPane language="en" controller={groupController({ events })} />
    );
    expect(container.querySelector('[data-bot-date-separator]')?.textContent).toBe('Today');
    expect(
      Array.from(
        container.querySelectorAll('article.bot-message'),
        (node) => node.querySelector('time')?.textContent ?? null
      )
    ).toEqual(['10:00', null, '10:03', '10:04']);
  });
  it('does not show invalid dates or group across missing timestamps', () => {
    const c = controller('alpha');
    c.thread.messages = [
      { id: '1', turnId: '1', role: 'assistant', text: 'First', timestamp: stamp(30, '10:00') },
      { id: '2', turnId: '2', role: 'assistant', text: 'Unknown', timestamp: 'invalid' },
      { id: '3', turnId: '3', role: 'assistant', text: 'Next', timestamp: stamp(30, '10:01') },
    ];
    const { container } = render(<BotConversationPane language="en" controller={c} />);
    const turns = container.querySelectorAll('.bot-turn');
    expect(Array.from(turns, (turn) => turn.getAttribute('data-grouped'))).toEqual([
      'false',
      'false',
      'false',
    ]);
    expect(
      Array.from(
        turns,
        (turn) => turn.querySelector('[data-message-time-outside]')?.textContent ?? null
      )
    ).toEqual(['4h', null, '3h']);
    expect(container.textContent).not.toContain('Invalid Date');
  });

  it('copies a Bot reply from the same footer as its relative time', async () => {
    const writeText = vi.fn(async () => {});
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const c = controller('alpha');
    c.thread.messages = [
      { id: '1', role: 'assistant', text: 'A reply', timestamp: stamp(30, '13:57') },
    ];
    try {
      const { container } = render(<BotConversationPane language="zh" controller={c} />);
      const footer = container.querySelector('.bot-turn-footer') as HTMLElement;
      const time = within(footer).getByText('3分钟前');
      expect(time.getAttribute('title')).toBe('13:57');
      fireEvent.click(within(footer).getByRole('button', { name: '复制' }));
      expect(await within(footer).findByRole('button', { name: '已复制' })).toBeTruthy();
      expect(writeText).toHaveBeenCalledWith('A reply');
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('places the forward action inside the hover footer alongside copy and omits bare text buttons', () => {
    const onShareMaterial = vi.fn();
    const c = controller('alpha');
    c.thread.messages = [
      {
        id: '1',
        role: 'assistant',
        text: '第一段结论。\n第二段细节。',
        timestamp: stamp(30, '14:00'),
      },
    ];
    const { container } = render(
      <BotConversationPane language="zh" controller={c} onShareMaterial={onShareMaterial} />
    );
    expect(container.querySelector('.bot-material-share')).toBeNull();
    const footer = container.querySelector('.bot-turn-footer') as HTMLElement;
    const forwardButton = within(footer).getByRole('button', { name: '转发给伙伴' });
    fireEvent.click(forwardButton);
    expect(onShareMaterial).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'bot',
        entityId: 'alpha',
        originalText: '第一段结论。\n第二段细节。',
      })
    );
  });

  it('renders received forwarded material as a quote card with optional note instead of raw receipt text', () => {
    const c = controller('alpha');
    const packet = `[Oria material handoff]\nUse the excerpt as supplied material and follow the user's note.\n${JSON.stringify(
      {
        receipt: 'uuid-hidden-999',
        source: { kind: 'bot', conversation: 'c1', message: 'm1', title: '侦察员' },
        excerpt: '这是一段被转发的调研摘要。',
        note: '帮你转过来了，参考这段写初稿',
      }
    )}`;
    c.thread.messages = [{ id: 'u1', role: 'user', text: packet, timestamp: stamp(30, '14:05') }];
    const { container } = render(<BotConversationPane language="zh" controller={c} />);
    const card = container.querySelector('[data-bot-forwarded-message]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('帮你转过来了，参考这段写初稿');
    expect(card.textContent).toContain('转发自 侦察员');
    expect(card.textContent).toContain('这是一段被转发的调研摘要。');
    expect(card.textContent).not.toContain('uuid-hidden-999');
  });

  it('places group member forward and copy actions inside the hover footer too', () => {
    const onShareMaterial = vi.fn();
    const c = groupController({
      events: [event('message.member', { member_id: 'ada', text: '群里的调研结论。' }, 1)],
    });
    const { container } = render(
      <BotGroupConversationPane language="zh" controller={c} onShareMaterial={onShareMaterial} />
    );
    expect(container.querySelector('.bot-material-share')).toBeNull();
    const footer = container.querySelector('.bot-group-turn .bot-turn-footer') as HTMLElement;
    expect(footer).toBeTruthy();
    expect(within(footer).getByRole('button', { name: '复制' })).toBeTruthy();
    fireEvent.click(within(footer).getByRole('button', { name: '转发给伙伴' }));
    expect(onShareMaterial).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'group',
        messageId: 'e1',
        originalText: '群里的调研结论。',
      })
    );
  });

  it('opens a right-click context menu on direct and group bubbles to copy, forward, or delete', () => {
    const onShareMaterial = vi.fn();
    const deleteMessage = vi.fn();
    const c = controller('alpha');
    c.deleteMessage = deleteMessage;
    c.thread.messages = [
      {
        id: 'm1',
        role: 'assistant',
        text: '第一段调研结论。第二段详细说明。',
        timestamp: stamp(30, '14:10'),
      },
    ];
    const { container, unmount } = render(
      <BotConversationPane language="zh" controller={c} onShareMaterial={onShareMaterial} />
    );
    const turn = container.querySelector('.bot-turn--assistant') as HTMLElement;
    fireEvent.contextMenu(turn, { clientX: 240, clientY: 180 });
    const menu = document.querySelector('[data-bot-message-context-menu]') as HTMLElement;
    expect(menu).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: '复制' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: '删除消息' })).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '转发给伙伴' }));
    expect(onShareMaterial).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'bot',
        entityId: 'alpha',
        originalText: '第一段调研结论。第二段详细说明。',
      })
    );
    expect(document.querySelector('[data-bot-message-context-menu]')).toBeNull();
    unmount();

    const onGroupForward = vi.fn();
    const g = groupController({
      events: [event('message.member', { member_id: 'ada', text: '群成员结论。' }, 1)],
    });
    const groupRender = render(
      <BotGroupConversationPane language="zh" controller={g} onShareMaterial={onGroupForward} />
    );
    const groupBubble = groupRender.container.querySelector(
      '.bot-group-member-message'
    ) as HTMLElement;
    fireEvent.contextMenu(groupBubble, { clientX: 200, clientY: 220 });
    const groupMenu = document.querySelector('[data-bot-message-context-menu]') as HTMLElement;
    expect(groupMenu).toBeTruthy();
    fireEvent.click(within(groupMenu).getByRole('menuitem', { name: '转发给伙伴' }));
    expect(onGroupForward).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'group',
        messageId: 'e1',
        originalText: '群成员结论。',
      })
    );
  });
});

// These checks exercise the rich stream API used by both panes while keeping legacy orb states valid.
describe('stream motion detail', () => {
  it.each([
    ['browser_preview', 'previewing'],
    ['read_file', 'inspecting'],
    ['web_search', 'searching'],
    ['delegate_task', 'handoff'],
  ] as const)('maps the current %s tool to %s', (tool, state) => {
    expect(botStreamMotionState('executing', tool)).toBe(state);
    expect(botStreamMotionState('awaiting-approval', tool)).toBe('awaiting-approval');
  });
  it('shows the live target name and actual tool name in the localized strip', () => {
    const { rerender } = render(
      <BotLiveStatusStrip motionState="handoff" language="zh" handoffTarget="research-partner" />
    );
    expect(document.querySelector('[data-bot-live-status]')?.textContent).toContain(
      '正在交接给 research-partner…'
    );
    rerender(
      <BotLiveStatusStrip motionState="searching" language="en" activeToolName="web_search" />
    );
    expect(document.querySelector('[data-bot-live-status]')?.textContent).toContain(
      'Running web_search…'
    );
  });
  it('presents an active group member once and ignores completed tools', () => {
    const c = groupController();
    c.state!.driver_status.member_activity = [
      { member_id: 'ada', status: 'completed', tool: 'browser_preview' },
      { member_id: 'linus', status: 'running', tool: 'web_search' },
    ];
    const { container } = render(<BotGroupConversationPane language="en" controller={c} />);
    const activity = container.querySelector('[data-bot-group-activity="running"]');
    expect(activity?.textContent).toContain('web_search');
    expect(
      activity?.querySelector('[data-oria-mascot]')?.getAttribute('data-oria-mascot-state')
    ).toBe('tool');
    expect(container.querySelector('[data-bot-group-activity="completed"]')).toBeNull();
    expect(container.querySelector('[data-bot-live-status]')).toBeNull();
  });

  it('keeps the direct conversation indicator on the timeline while prose streams', () => {
    const c = { ...controller('alpha'), running: true };
    c.thread = { ...c.thread, running: true };
    const { container, rerender } = render(<BotConversationPane language="en" controller={c} />);
    rerender(
      <BotConversationPane
        language="en"
        controller={{ ...c, thread: { ...c.thread, draft: 'A streamed reply' } }}
      />
    );
    expect(container.querySelector('.bot-live-turn')).toBeTruthy();
    expect(container.querySelector('[data-bot-live-status]')).toBeNull();
  });
});
