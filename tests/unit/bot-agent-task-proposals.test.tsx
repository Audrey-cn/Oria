import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTaskProposal } from '../../electron/shared/bot-task-ledger';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import {
  BotConversationPane,
  botComposerDrafts,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import { dismissBotGuidedOnboarding } from '../../src/modules/bot-shell/model/botGuidedOnboarding';

function card(id: string, profile: string | null, displayName: string) {
  return {
    id,
    profile,
    displayName,
    subtitle: '',
    updatedAt: null,
    running: false,
    kind: 'direct' as const,
    linkedSessionCount: 1,
    linkedRoutineCount: 0,
  };
}

function controller(
  selected: ReturnType<typeof card>,
  cards: ReturnType<typeof card>[]
): BotShellController {
  return {
    selectedBot: selected,
    cards,
    allCards: cards,
    totalBots: cards.length,
    selectedProfile: selected.profile,
    activeSessionId: `${selected.id}-session`,
    activeSessionEpoch: 0,
    activeHistoryPrefetched: false,
    workspace: '/repos/Oria',
    search: '',
    scope: 'all',
    loading: false,
    running: false,
    error: null,
    creating: false,
    canCreateBot: true,
    drawerTab: null,
    thread: {
      messages: [{ id: 'm1', role: 'assistant', text: 'hi' }],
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
    createBot: vi.fn(async () => true),
    setDrawerTab: vi.fn(),
    updateBotAppearance: vi.fn(),
    randomizeBotAppearance: vi.fn(),
    setBotModel: vi.fn(async () => false),
  } as unknown as BotShellController;
}

function ledgerMock(initial: AgentTaskProposal[]) {
  let pending = initial;
  let push: ((next: AgentTaskProposal[]) => void) | undefined;
  const created: BotTaskRecord[] = [];
  return {
    create: vi.fn(
      async (input: { botId: string; prompt: string; tier?: string; backend: string }) => {
        const now = Date.now();
        const record = {
          id: `task-${created.length + 1}`,
          botId: input.botId,
          title: input.prompt,
          prompt: input.prompt,
          tier: input.tier ?? 'long-running',
          backend: input.backend,
          status: 'running',
          budget: { maxDurationMs: 1, maxRetries: 1, checkpointIntervalMs: 1 },
          createdAt: now,
          updatedAt: now,
          retryCount: 0,
          approvals: [],
          tokenUsage: { input: 0, output: 0, total: 0 },
          eventSeq: 1,
        } as unknown as BotTaskRecord;
        created.push(record);
        return record;
      }
    ),
    list: vi.fn(async () => created),
    get: vi.fn(),
    events: vi.fn(async () => []),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    resolveApproval: vi.fn(),
    acknowledge: vi.fn(),
    onChanged: vi.fn(() => () => undefined),
    listAgentProposals: vi.fn(async () => pending),
    resolveAgentProposal: vi.fn(async (id: string, decision: 'confirmed' | 'dismissed') => {
      pending = pending.filter((item) => item.id !== id);
      push?.(pending);
      return { ok: true, status: decision };
    }),
    onAgentProposal: vi.fn((cb: (next: AgentTaskProposal[]) => void) => {
      push = cb;
      return () => {
        push = undefined;
      };
    }),
    offer(next: AgentTaskProposal[]) {
      pending = next;
      act(() => push?.(next));
    },
  };
}

const startProposal: AgentTaskProposal = {
  id: 'p-start',
  kind: 'start',
  createdAt: 1,
  expiresAt: Date.now() + 60_000,
  bot: 'default',
  prompt: '把全仓类型错误修完',
  mode: 'overnight',
};

beforeEach(() => {
  window.localStorage.clear();
  botComposerDrafts.clear();
  dismissBotGuidedOnboarding();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Agent-proposed tasks go through the custody launch card', () => {
  it('shows the card without starting anything, then confirms through the normal submit path', async () => {
    const ledger = ledgerMock([startProposal]);
    Object.assign(window.electronAPI, { botTaskLedger: ledger });
    const bot = card('default', null, 'Oria');
    render(<BotConversationPane language="zh" controller={controller(bot, [bot])} />);

    await screen.findByText('Oria 建议进入托管模式');
    expect(screen.getByText('把全仓类型错误修完')).toBeTruthy();
    expect((screen.getByRole('radio', { name: /过夜托管/ }) as HTMLInputElement).checked).toBe(
      true
    );
    // It is the Agent's proposal, so there is no "send as chat" shortcut.
    expect(screen.queryByRole('button', { name: '按普通聊天发' })).toBeNull();
    expect(ledger.create).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '开始托管' }));
    await waitFor(() => expect(ledger.create).toHaveBeenCalledTimes(1));
    expect(ledger.create).toHaveBeenCalledWith(
      expect.objectContaining({
        tier: 'overnight',
        prompt: '把全仓类型错误修完',
        metadata: expect.objectContaining({ custodyMode: true, submissionId: expect.any(String) }),
      })
    );
    await waitFor(() =>
      expect(ledger.resolveAgentProposal).toHaveBeenCalledWith('p-start', 'confirmed')
    );
  });

  it('dismissing leaves the composer draft untouched and never creates a task', async () => {
    const ledger = ledgerMock([startProposal]);
    Object.assign(window.electronAPI, { botTaskLedger: ledger });
    const bot = card('default', null, 'Oria');
    render(<BotConversationPane language="zh" controller={controller(bot, [bot])} />);
    const composer = screen.getByRole('textbox', { name: '消息' }) as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: '我自己正在写的话' } });
    await screen.findByText('Oria 建议进入托管模式');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() =>
      expect(ledger.resolveAgentProposal).toHaveBeenCalledWith('p-start', 'dismissed')
    );
    expect(screen.queryByText('Oria 建议进入托管模式')).toBeNull();
    expect(composer.value).toBe('我自己正在写的话');
    expect(ledger.create).not.toHaveBeenCalled();
  });

  it('removes the card when the proposal is settled or expires elsewhere', async () => {
    const ledger = ledgerMock([startProposal]);
    Object.assign(window.electronAPI, { botTaskLedger: ledger });
    const bot = card('default', null, 'Oria');
    render(<BotConversationPane language="zh" controller={controller(bot, [bot])} />);
    await screen.findByText('Oria 建议进入托管模式');
    ledger.offer([]);
    await waitFor(() => expect(screen.queryByText('Oria 建议进入托管模式')).toBeNull());
  });

  it('asks before stopping a task and only confirms on the explicit button', async () => {
    const ledger = ledgerMock([
      {
        id: 'p-cancel',
        kind: 'cancel',
        createdAt: 1,
        expiresAt: Date.now() + 60_000,
        taskId: 't1',
        taskTitle: '夜间爬取',
      },
    ]);
    Object.assign(window.electronAPI, { botTaskLedger: ledger });
    const bot = card('default', null, 'Oria');
    render(<BotConversationPane language="en" controller={controller(bot, [bot])} />);
    await screen.findByText('Oria wants to stop a task');
    expect(screen.getByText(/Stop "夜间爬取"\?/)).toBeTruthy();
    expect(ledger.resolveAgentProposal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep running' }));
    await waitFor(() =>
      expect(ledger.resolveAgentProposal).toHaveBeenCalledWith('p-cancel', 'dismissed')
    );
  });

  it('targets the Bot the Agent named when it is another direct Bot', async () => {
    const ledger = ledgerMock([{ ...startProposal, bot: 'scout' }]);
    Object.assign(window.electronAPI, { botTaskLedger: ledger });
    const chief = card('default', null, 'Oria');
    const scout = card('scout', 'scout', 'Scout');
    render(<BotConversationPane language="zh" controller={controller(chief, [chief, scout])} />);
    await screen.findByRole('button', { name: /转派给 Scout|开始托管/ });
    fireEvent.click(screen.getByRole('button', { name: /转派给 Scout|开始托管/ }));
    await waitFor(() => expect(ledger.create).toHaveBeenCalledTimes(1));
    expect(ledger.create).toHaveBeenCalledWith(expect.objectContaining({ botId: 'scout' }));
  });
});
