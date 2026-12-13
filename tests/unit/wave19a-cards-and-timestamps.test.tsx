import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BotConversationPane,
  BotDateSeparator,
  botComposerDrafts,
  botComposerQueues,
  botTimestampGrouped,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';
import {
  emptyBotInteractiveRuntime,
  type BotApprovalRequest,
} from '../../src/modules/bot-shell/model/botInteractiveCards';
import type { HarnessFocusEvent, HarnessQuestionEvent } from '../../src/modules/harness-ui/types';
import type { BotMessage, BotThread } from '../../src/modules/bot-shell/model/types';
import {
  persistBotRuntimeInteractive,
  resetBotRuntimePersistence,
} from '../../src/modules/bot-shell/model/botRuntimePersistence';

const at = (minutes: number, milliseconds = 0) =>
  new Date(2026, 10, 30, 9, minutes, 0, milliseconds).toISOString();

function message(id: string, overrides: Partial<BotMessage> = {}): BotMessage {
  return { id, role: 'assistant', text: `Reply ${id}`, timestamp: at(0), ...overrides };
}

function controller(overrides: Partial<BotShellController> = {}): BotShellController {
  const bot = {
    id: 'alpha',
    profile: 'alpha',
    displayName: 'Alpha',
    subtitle: '',
    updatedAt: null,
    running: false,
    linkedSessionCount: 1,
    linkedRoutineCount: 0,
    kind: 'direct' as const,
  };
  return {
    cards: [bot],
    allCards: [bot],
    totalBots: 1,
    selectedBot: bot,
    selectedProfile: 'alpha',
    selectProfile: vi.fn(),
    selectBot: vi.fn(),
    scope: 'all',
    setScope: vi.fn(),
    activeSessionId: 'a',
    workspace: '/tmp/wave19a',
    thread: {
      messages: [],
      draft: '',
      running: false,
      loading: false,
      loaded: true,
      revision: 0,
      error: null,
    },
    search: '',
    setSearch: vi.fn(),
    loading: false,
    error: null,
    refresh: vi.fn(async () => {}),
    retryConversation: vi.fn(),
    sendPrompt: vi.fn(async () => true),
    stopTurn: vi.fn(async () => {}),
    createBot: vi.fn(async () => true),
    pendingApprovals: [],
    taskRecoveries: [],
    resolveApproval: vi.fn(),
    creating: false,
    canCreateBot: true,
    running: false,
    drawerTab: null,
    setDrawerTab: vi.fn(),
    info: { loading: false, memory: null, memories: null, routines: [], errors: {} },
    archives: [],
    updateBotAppearance: vi.fn(),
    randomizeBotAppearance: vi.fn(),
    modelState: {
      catalog: null,
      selection: null,
      loading: false,
      saving: false,
      error: null,
      feedback: null,
      confirmation: null,
    },
    setBotModel: vi.fn(async () => true),
    ...overrides,
  };
}

function paneWithMessages(messages: BotMessage[], thread: Partial<BotThread> = {}) {
  const c = controller();
  c.thread = { ...c.thread, messages, ...thread };
  return c;
}

// The draft only reads these three group-controller fields; all Bot pane behavior
// uses the complete, typed controller above.
const draftGroups = () =>
  ({
    available: true,
    creating: false,
    createGroupRoom: vi.fn(async () => true),
  }) as BotGroupsController;

const botDraft = '```newcc-bot-draft\n{"name":"researcher","displayName":"Researcher"}\n```';
const groupDraft = '```newcc-group-draft\n{"name":"Research circle","members":["alpha"]}\n```';

beforeEach(() => {
  resetBotRuntimePersistence();
  botComposerDrafts.clear();
  botComposerQueues.clear();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCore: { onEvent: vi.fn(() => () => {}) },
      oriaCoreRuntime: {
        respondApproval: vi.fn(async ({ approvalId }: { approvalId: string }) => ({
          resolved: 1,
          approvalId,
        })),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  botComposerDrafts.clear();
  botComposerQueues.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function chiefConversation(c: BotShellController): BotShellController {
  return { ...c, selectedProfile: null, selectedBot: { ...c.selectedBot!, profile: null } };
}

describe('Track 19A turn composition', () => {
  it('keeps draft cards and artifacts beside prose in the owning assistant turn', () => {
    const c = paneWithMessages([
      message('mixed', {
        text: `**Review this plan.**\n\n${botDraft}\n\n${groupDraft}\n\nFinal note.`,
        artifactPaths: ['/tmp/wave19a/report.pdf'],
        toolSteps: [
          {
            id: 'write',
            name: 'write_file',
            status: 'complete',
            changes: [
              { path: 'report.pdf', additions: 1 },
              { path: 'report.ts', additions: 2 },
            ],
          },
        ],
      }),
    ]);
    const view = render(
      <BotConversationPane
        language="en"
        controller={chiefConversation(c)}
        groupsController={draftGroups()}
      />
    );
    const turn = view.container.querySelector('.bot-turn.bot-turn--assistant')!;
    const prose = turn.querySelectorAll('article.bot-message--assistant');
    expect(prose).toHaveLength(1);
    expect(turn.getAttribute('data-grouped')).toBe('false');
    expect(prose[0].querySelector('.bot-markdown strong')?.textContent).toBe('Review this plan.');
    expect(prose[prose.length - 1].textContent).toContain('Final note.');
    for (const article of prose) {
      expect(article.querySelector('[data-interactive-card], [data-bot-turn-tail]')).toBeNull();
      expect(article.querySelector('.bot-message-label, time')).toBeNull();
      expect(Array.from(article.children).every((child) => child.matches('.bot-markdown'))).toBe(
        true
      );
    }
    for (const selector of [
      '[data-interactive-card="bot-draft"]',
      '[data-interactive-card="group-draft"]',
      '[data-bot-turn-tail]',
    ]) {
      const output = turn.querySelector(selector)!;
      expect(output, selector).toBeTruthy();
      expect(output.closest('.bot-turn')).toBe(turn);
      expect(output.closest('article.bot-message--assistant')).toBeNull();
      expect(output.closest('[data-bot-turn-tail]')).toBeTruthy();
    }
    const tail = turn.querySelector('[data-bot-turn-tail]')!;
    expect(prose[0].nextElementSibling).toBe(tail);
    expect(tail.querySelector('[data-bot-artifacts]')?.textContent).toContain('report.pdf');
    const changes = within(tail as HTMLElement).getByRole('button', { name: 'Updated 1 file' });
    fireEvent.click(changes);
    expect(tail.querySelector('[data-bot-changes-card]')?.textContent).toContain('report.ts');
    expect(tail.querySelector('[data-bot-changes-card]')?.textContent).not.toContain('report.pdf');
    const time = turn.querySelector('time[data-message-time-outside]')!;
    expect(
      prose[prose.length - 1].compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('omits an empty prose article for a card-only answer', () => {
    const view = render(
      <BotConversationPane
        language="en"
        controller={chiefConversation(paneWithMessages([message('card', { text: botDraft })]))}
      />
    );
    const turn = view.container.querySelector('.bot-turn.bot-turn--assistant')!;
    expect(turn.querySelector('[data-interactive-card="bot-draft"]')).toBeTruthy();
    expect(turn.querySelector('article.bot-message--assistant')).toBeNull();
  });

  it('keeps live delegation progress outside the streaming prose article', () => {
    const c = paneWithMessages([], { draft: 'Preparing the report.', running: true });
    c.running = true;
    c.taskRecoveries = [{ id: 'batch', sessionId: 'a', status: 'running', summary: 'Review' }];
    const view = render(<BotConversationPane language="en" controller={c} />);
    const pill = view.container.querySelector('[data-interactive-card="task-recovery"]')!;
    const turn = pill.closest('.bot-turn.bot-turn--assistant')!;
    expect(turn).toBeTruthy();
    expect(pill.closest('article')).toBeNull();
    expect(turn.querySelector('article')?.textContent).toContain('Preparing the report.');
    expect(turn.querySelector('time[data-message-time-outside]')).toBeNull();
    expect(turn.querySelector('time[aria-hidden="true"]')).toBeTruthy();
  });

  it('suppresses tool narration and waits for settlement before showing the single changes card', () => {
    const change = {
      id: 'write',
      name: 'write_file',
      status: 'complete' as const,
      changes: [{ path: 'notes.md', additions: 1 }],
    };
    const c = paneWithMessages(
      [
        message('first', { turnId: 't', text: '我先读取文件：', toolSteps: [change] }),
        message('second', { turnId: 't', text: '再核对修改结果：' }),
      ],
      { draft: 'Live continuation', draftTurnId: 't', draftToolSteps: [change] }
    );
    const app = render(<BotConversationPane language="en" controller={c} />);
    const bubbles = app.container.querySelectorAll('.bot-message--assistant');
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0].textContent).toBe('Live continuation');
    expect(screen.queryByRole('button', { name: 'Updated 1 file' })).toBeNull();
    c.thread = {
      ...c.thread,
      draft: '',
      draftToolSteps: [],
      messages: [
        ...c.thread.messages,
        message('final', { turnId: 't', text: 'Live continuation', toolSteps: [change] }),
        message('user', { role: 'user' }),
        message('third', { turnId: 'next' }),
        message('fourth', { turnId: 'another' }),
      ],
    };
    app.rerender(<BotConversationPane language="en" controller={c} />);
    const settled = app.container.querySelectorAll('.bot-message--assistant');
    expect(settled).toHaveLength(3);
    expect(settled[0].textContent).toBe('Live continuation');
    const changes = screen.getByRole('button', { name: 'Updated 1 file' });
    expect(changes.closest('[data-bot-turn-tail]')?.previousElementSibling).toBe(settled[0]);
    fireEvent.click(changes);
    expect(screen.getByText('+1')).toBeTruthy();
  });

  it('keeps substantive earlier replies in order through tool settlement', () => {
    const c = paneWithMessages([
      message('first', {
        turnId: 't',
        text: 'Sign-in failed. The upload is still pending.',
        toolSteps: [{ id: 'save', name: 'write_file', status: 'complete' }],
      }),
      message('second', { turnId: 't', text: 'A local copy was saved.' }),
    ]);
    const app = render(<BotConversationPane language="en" controller={c} />);
    const body = app.container.querySelector('.bot-message--assistant')?.textContent;
    expect(body).toMatch(
      /Sign-in failed\. The upload is still pending\.\s+A local copy was saved\./
    );
  });

  it('shows the group sender only before the first bubble and outside its article', () => {
    const c = paneWithMessages([message('one'), message('two', { timestamp: at(1) })]);
    c.selectedBot = { ...c.selectedBot!, kind: 'group', displayName: 'Research circle' };
    const view = render(<BotConversationPane language="en" controller={c} />);
    const turns = view.container.querySelectorAll('.bot-turn--assistant');
    expect(turns[0].querySelector('.bot-message-label')?.textContent).toBe('Research circle');
    expect(turns[0].querySelector('article .bot-message-label')).toBeNull();
    expect(turns).toHaveLength(1);
    expect(turns[0].textContent).toContain('Reply two');
  });
});

describe('Track 19A approval dock and receipts', () => {
  const approval = (id: string, extra: Partial<BotApprovalRequest> = {}): BotApprovalRequest => ({
    id,
    sessionId: 'a',
    toolName: 'terminal',
    summary: `Run ${id}`,
    ...extra,
  });

  it('shows one pending approval immediately before the composer and cycles both requests', () => {
    const c = paneWithMessages([message('reply')]);
    c.running = true;
    c.pendingApprovals = [approval('first'), approval('second')];
    const view = render(<BotConversationPane language="en" controller={c} />);
    const dock = view.container.querySelector('[data-bot-approval-dock]') as HTMLElement;
    expect(view.container.querySelectorAll('[data-bot-approval-dock]')).toHaveLength(1);
    expect(dock.closest('form')).toBe(view.container.querySelector('.bot-composer-area'));
    const dispatchGroup = view.container.querySelector('[data-bot-dispatch-mode-group]');
    const composer = view.container.querySelector('.bot-composer');
    expect(dock.nextElementSibling).toBe(dispatchGroup);
    expect(dispatchGroup?.nextElementSibling).toBe(composer);
    expect(screen.getByRole('log').contains(dock)).toBe(false);
    expect(dock.querySelectorAll('[data-interactive-card="approval"]')).toHaveLength(1);
    expect(within(dock).getByText('Run first')).toBeTruthy();
    expect(dock.textContent).toContain('1 / 2');
    expect(view.container.querySelector('[data-bot-live-status]')).toBeNull();
    fireEvent.click(within(dock).getByRole('button', { name: 'Next approval' }));
    expect(within(dock).getByText('Run second')).toBeTruthy();
    expect(within(dock).queryByText('Run first')).toBeNull();
    expect(dock.textContent).toContain('2 / 2');
    fireEvent.click(within(dock).getByRole('button', { name: 'Previous approval' }));
    expect(within(dock).getByText('Run first')).toBeTruthy();
    expect(dock.textContent).toContain('1 / 2');
    view.rerender(
      <BotConversationPane
        language="en"
        controller={{ ...c, pendingApprovals: [approval('second')] }}
      />
    );
    expect(within(dock).getByText('Run second')).toBeTruthy();
    expect(dock.querySelectorAll('[data-interactive-card="approval"]')).toHaveLength(1);
    expect(within(dock).queryByRole('button', { name: 'Previous approval' })).toBeNull();
    expect(within(dock).queryByRole('button', { name: 'Next approval' })).toBeNull();
  });

  it('shows the prompt, approval, question, and progress one at a time in priority order', () => {
    const c = paneWithMessages([message('reply')]);
    c.pendingApprovals = [approval('first')];
    const state = emptyBotInteractiveRuntime();
    persistBotRuntimeInteractive('a', {
      ...state,
      pendingPrompt: {
        kind: 'clarify',
        sessionId: 'a',
        requestId: 'p',
        payload: { prompt: 'Which file?' },
      },
    });
    let focus: (event: HarnessFocusEvent, sessionId: string) => void;
    let question: (event: HarnessQuestionEvent, sessionId: string) => void;
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        ...window.electronAPI,
        harnessProgress: {
          onFocus: (callback: typeof focus) => {
            focus = callback;
            return () => {};
          },
          onQuestion: (callback: typeof question) => {
            question = callback;
            return () => {};
          },
          onSteps: () => () => {},
        },
      },
    });
    const view = render(<BotConversationPane language="en" controller={c} />);
    act(() => {
      focus({ focus: 'Inspecting files', updatedAt: 'now' }, 'a');
      question(
        {
          questions: [
            { question: 'Pick a format', options: ['HTML', 'PDF'], isMultiSelect: false },
          ],
          createdAt: 'now',
        },
        'a'
      );
    });
    const approvalDock = () => view.container.querySelector('[data-bot-approval-dock]');
    expect(
      view.container.querySelector('article [data-bot-prompt="clarify"]')?.textContent
    ).toContain('Which file?');
    expect(screen.getByText('3 more queued')).toBeTruthy();
    expect(approvalDock()).toBeNull();
    expect(screen.queryByTestId('clarification-question-card')).toBeNull();
    expect(screen.queryByTestId('harness-progress-bar')).toBeNull();

    persistBotRuntimeInteractive('a', state);
    view.rerender(<BotConversationPane language="en" controller={c} />);
    expect(approvalDock()).toBeTruthy();
    expect(screen.getByText('2 more queued')).toBeTruthy();
    expect(screen.queryByTestId('clarification-question-card')).toBeNull();

    view.rerender(
      <BotConversationPane language="en" controller={{ ...c, pendingApprovals: [] }} />
    );
    expect(approvalDock()).toBeNull();
    expect(screen.getByText('1 more queued')).toBeTruthy();
    fireEvent.click(
      within(screen.getByTestId('clarification-question-card')).getByRole('button', {
        name: 'Dismiss',
      })
    );
    expect(screen.getByTestId('harness-progress-bar')).toBeTruthy();
    expect(view.container.querySelector('[data-composer-dock-queue]')).toBeNull();
  });

  it('approves each request in the current conversation once', async () => {
    const c = paneWithMessages([message('reply')]);
    c.pendingApprovals = [
      approval('first'),
      approval('second'),
      approval('elsewhere', { sessionId: 'b' }),
    ];
    render(<BotConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve all (2)' }));
    await waitFor(() => expect(c.resolveApproval).toHaveBeenCalledTimes(2));
    const respond = window.electronAPI.oriaCoreRuntime!.respondApproval;
    expect(respond).toHaveBeenNthCalledWith(1, {
      sessionId: 'a',
      approvalId: 'first',
      choice: 'once',
    });
    expect(respond).toHaveBeenNthCalledWith(2, {
      sessionId: 'a',
      approvalId: 'second',
      choice: 'once',
    });
  });

  it('moves a resolved approval into its message tail and keeps unbound receipts in the log', async () => {
    const c = paneWithMessages([message('owning-message')]);
    const owned: BotApprovalRequest & { messageId: string } = {
      ...approval('owned'),
      messageId: 'owning-message',
    };
    c.pendingApprovals = [owned, approval('unbound')];
    const view = render(<BotConversationPane language="en" controller={c} />);
    const dock = view.container.querySelector('[data-bot-approval-dock]') as HTMLElement;
    await act(async () =>
      fireEvent.click(within(dock).getByRole('button', { name: 'Allow once' }))
    );
    expect(c.resolveApproval).toHaveBeenCalledWith('owned');
    expect(window.electronAPI.oriaCoreRuntime.respondApproval).toHaveBeenCalledWith({
      sessionId: 'a',
      approvalId: 'owned',
      choice: 'once',
    });
    view.rerender(
      <BotConversationPane language="en" controller={{ ...c, pendingApprovals: [] }} />
    );
    expect(view.container.querySelector('[data-bot-approval-dock]')).toBeNull();
    const receipts = view.container.querySelectorAll('[data-approval-receipt]');
    expect(receipts).toHaveLength(2);
    const ownedReceipt = Array.from(receipts).find((entry) =>
      entry.textContent?.includes('Run owned')
    )!;
    expect(ownedReceipt.closest('.bot-turn--assistant')?.textContent).toContain(
      'Reply owning-message'
    );
    expect(ownedReceipt.closest('[data-bot-turn-tail]')).toBeTruthy();
    expect(ownedReceipt.closest('article')).toBeNull();
    expect(ownedReceipt.textContent).toContain('Allowed once');
    expect(ownedReceipt.querySelector('[data-approval-card]')).toBeNull();
    const fallback = screen.getByRole('log').querySelector('[data-bot-approval-receipts]')!;
    expect(fallback.textContent).toContain('Run unbound');
    expect(fallback.contains(ownedReceipt)).toBe(false);
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  });
});

describe('Track 19A timestamps', () => {
  it('uses a strict five-minute same-day grouping boundary', () => {
    expect(botTimestampGrouped(at(4, 59_999), at(0), true)).toBe(true);
    expect(botTimestampGrouped(at(5), at(0), true)).toBe(false);
    expect(botTimestampGrouped(at(0), at(1), true)).toBe(false);
    expect(botTimestampGrouped(at(1), at(0), false)).toBe(false);
    expect(botTimestampGrouped('invalid', at(0), true)).toBe(false);
    expect(
      botTimestampGrouped(
        new Date(2026, 11, 1, 0, 1).toISOString(),
        new Date(2026, 10, 30, 23, 59).toISOString(),
        true
      )
    ).toBe(false);
  });

  it('renders each time below its bubble and marks only group tails for persistent display', () => {
    const view = render(
      <BotConversationPane
        language="en"
        controller={paneWithMessages([
          message('one', { turnId: '1' }),
          message('two', { turnId: '2', timestamp: at(4, 59_999) }),
          message('three', { turnId: '3', timestamp: at(9, 59_999) }),
          message('user', { role: 'user', text: 'My message', timestamp: at(10) }),
          message('user-two', { role: 'user', text: 'Follow-up', timestamp: at(11) }),
        ])}
      />
    );
    const turns = view.container.querySelectorAll('.bot-turn');
    expect(Array.from(turns, (turn) => turn.getAttribute('data-grouped'))).toEqual([
      'false',
      'true',
      'false',
      'false',
      'true',
    ]);
    expect(
      Array.from(turns, (turn) => turn.querySelector('time')?.getAttribute('data-group-tail'))
    ).toEqual(['false', 'true', 'true', 'false', 'true']);
    for (const turn of turns) {
      const bubble = turn.querySelector('article')!;
      const time = turn.querySelector('time.bot-turn-time[data-message-time-outside]')!;
      expect(time).toBeTruthy();
      expect(time.closest('article')).toBeNull();
      expect(bubble.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('groups omitted kinds as chat and starts a fresh group after a digest', () => {
    const view = render(
      <BotConversationPane
        language="en"
        controller={paneWithMessages([
          message('explicit-chat', { turnId: '1', kind: 'chat' }),
          message('implicit-chat', { turnId: '2', timestamp: at(1) }),
          message('digest', { kind: 'digest', timestamp: at(2) }),
          message('after-digest', { kind: 'chat', timestamp: at(3) }),
        ])}
      />
    );
    const turns = view.container.querySelectorAll('.bot-turn--assistant');
    expect(turns[1].getAttribute('data-grouped')).toBe('true');
    expect(turns[0].querySelector('time')?.getAttribute('data-group-tail')).toBe('false');
    expect(turns[1].querySelector('time')?.getAttribute('data-group-tail')).toBe('true');
    expect(turns[2].getAttribute('data-grouped')).toBe('false');
    expect(turns[3].getAttribute('data-grouped')).toBe('false');
  });

  it.each(['en', 'zh'] as const)(
    'includes the year on older calendar separators in %s',
    (language) => {
      vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 0, 1, 12).getTime());
      const view = render(
        <BotDateSeparator timestamp={new Date(2025, 11, 31, 9).toISOString()} language={language} />
      );
      expect(view.container.textContent).toContain('2025');
    }
  );

  it('inserts a same-day time gap at five minutes and omits it below that boundary', () => {
    const c = paneWithMessages([
      message('one', { turnId: '1' }),
      message('two', { turnId: '2', timestamp: at(4, 59_999) }),
      message('three', { turnId: '3', timestamp: at(9, 59_999) }),
    ]);
    const view = render(<BotConversationPane language="en" controller={c} />);
    const gaps = view.container.querySelectorAll('[data-bot-time-gap]');
    expect(gaps).toHaveLength(1);
    const third = screen.getByText('Reply three').closest('.bot-turn')!;
    expect(gaps[0].compareDocumentPosition(third) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('never adds an outside timestamp to the streaming turn', () => {
    const c = paneWithMessages([message('settled', { role: 'user' })], {
      draft: 'Live answer',
      running: true,
    });
    c.running = true;
    const view = render(<BotConversationPane language="en" controller={c} />);
    const live = screen.getByText('Live answer').closest('.bot-turn--assistant')!;
    expect(live).toBeTruthy();
    expect(live.querySelector('time[data-message-time-outside], .bot-message-label')).toBeNull();
    expect(live.querySelector('time[aria-hidden="true"]')).toBeTruthy();
    expect(view.container.querySelectorAll('time[data-message-time-outside]')).toHaveLength(1);
  });
});

describe('Track 19A composer presence', () => {
  it('moves idle → focused → typing → focused and cancels typing settlement on blur', () => {
    vi.useFakeTimers();
    const view = render(<BotConversationPane language="en" controller={controller()} />);
    const pane = view.container.querySelector('main.bot-conversation')!;
    const input = screen.getByRole('textbox', { name: 'Message' });
    expect(pane.getAttribute('data-composer-state')).toBe('idle');
    fireEvent.focus(input);
    expect(pane.getAttribute('data-composer-state')).toBe('focused');
    fireEvent.change(input, { target: { value: 'Typing a message' } });
    expect(pane.getAttribute('data-composer-state')).toBe('typing');
    act(() => vi.advanceTimersByTime(899));
    expect(pane.getAttribute('data-composer-state')).toBe('typing');
    act(() => vi.advanceTimersByTime(1));
    expect(pane.getAttribute('data-composer-state')).toBe('focused');
    fireEvent.change(input, { target: { value: 'Another keystroke' } });
    expect(pane.getAttribute('data-composer-state')).toBe('typing');
    fireEvent.blur(input);
    expect(pane.getAttribute('data-composer-state')).toBe('idle');
    act(() => vi.advanceTimersByTime(2_000));
    expect(pane.getAttribute('data-composer-state')).toBe('idle');
  });
});
