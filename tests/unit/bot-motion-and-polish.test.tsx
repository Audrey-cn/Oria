import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { useAppStore } from '../../src/stores/useAppStore';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import {
  BotConversationPane,
  botComposerDrafts,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import {
  botCombinedMotionState,
  botMotionStates,
  botTaskMotionSignals,
  resolveBotMotionState,
  type BotMotionState,
} from '../../src/modules/bot-shell/model/botMotion';
import {
  defaultObjectCompanion,
  saveBotAppearance,
} from '../../src/modules/bot-shell/model/botAppearance';
import { classifyBotPromptTier } from '../../src/modules/bot-shell/model/botPromptRouter';
import { normalizeProfileId } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotOriaCoreApi, BotSession } from '../../src/modules/bot-shell/model/types';
import { writeBotBackendConfig } from '../../src/shared/lib/botBackendStorage';

vi.mock('../../src/modules/bot-shell/components/BotProfileSettingsPanel', async () => {
  const react = await import('react');
  return {
    BotProfileSettingsPanel: ({
      onDirtyChange,
    }: {
      onDirtyChange?: (dirty: boolean, discard: () => void) => void;
    }) => {
      react.useEffect(() => {
        onDirtyChange?.(true, (globalThis as { __discard?: () => void }).__discard ?? (() => {}));
        return () => onDirtyChange?.(false, () => {});
      }, [onDirtyChange]);
      return react.createElement('div', { 'data-testid': 'settings-panel' }, 'settings');
    },
  };
});

function task(over: Partial<BotTaskRecord> = {}): BotTaskRecord {
  return {
    id: 't1',
    botId: 'alpha',
    title: '夜间重构',
    prompt: 'refactor',
    tier: 'long-running',
    backend: 'oriaCore',
    status: 'running',
    budget: { maxDurationMs: 1, maxRetries: 1, checkpointIntervalMs: 1 },
    createdAt: 1,
    updatedAt: 1,
    retryCount: 0,
    approvals: [],
    tokenUsage: { input: 0, output: 0, total: 0 },
    eventSeq: 0,
    ...over,
  };
}
const deliveredTask = (over: Partial<BotTaskRecord> = {}) =>
  task({
    id: 'd1',
    status: 'completed',
    delivery: {
      summary: 'done',
      artifacts: [],
      pendingApprovals: [],
      durationMs: 1,
      tokenUsage: { input: 0, output: 0, total: 0 },
      deliveredAt: 2,
      acknowledgedAt: null,
    },
    ...over,
  });
const approvalTask = (over: Partial<BotTaskRecord> = {}) =>
  task({
    id: 'a1',
    status: 'awaiting_approval',
    approvals: [{ id: 'ap', kind: 'command', summary: 'rm -rf', risk: 'high', requestedAt: 1 }],
    ...over,
  });

let ledger: Record<string, ReturnType<typeof vi.fn>>;
function installLedger(list: BotTaskRecord[] = []) {
  ledger = {
    list: vi.fn().mockResolvedValue(list),
    onChanged: vi.fn(() => () => {}),
    create: vi.fn().mockResolvedValue(task()),
    resolveApproval: vi.fn().mockResolvedValue(task()),
    acknowledge: vi.fn().mockResolvedValue(task()),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    events: vi.fn().mockResolvedValue([]),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { botTaskLedger: ledger },
  });
}

beforeEach(() => {
  installLedger();
  sessionStorage.clear();
  localStorage.clear();
  botComposerDrafts.clear();
});
afterEach(() => {
  cleanup();
  delete (globalThis as { __discard?: () => void }).__discard;
  Reflect.deleteProperty(window, 'electronAPI');
  vi.restoreAllMocks();
});

describe('resolveBotMotionState', () => {
  it('exposes the full eight-state union', () => {
    expect([...botMotionStates].sort()).toEqual(
      [
        'idle',
        'thinking',
        'executing',
        'awaiting-approval',
        'collaborating',
        'overnight',
        'delivered',
        'error',
      ].sort()
    );
  });

  it('honours error > awaiting-approval > overnight > executing > collaborating > thinking > delivered > idle', () => {
    const signals = {
      error: true,
      awaitingApproval: true,
      overnight: true,
      executing: true,
      collaborating: true,
      running: true,
      delivered: true,
    };
    const order: Array<[keyof typeof signals, BotMotionState]> = [
      ['error', 'error'],
      ['awaitingApproval', 'awaiting-approval'],
      ['overnight', 'overnight'],
      ['executing', 'executing'],
      ['collaborating', 'collaborating'],
      ['running', 'thinking'],
      ['delivered', 'delivered'],
    ];
    const remaining: Partial<typeof signals> = { ...signals };
    for (const [key, expected] of order) {
      expect(resolveBotMotionState(remaining)).toBe(expected);
      delete remaining[key];
    }
    expect(resolveBotMotionState(remaining)).toBe('idle');
    expect(resolveBotMotionState({})).toBe('idle');
  });

  it('keeps the legacy signal behaviour for old callers', () => {
    expect(resolveBotMotionState({ running: true })).toBe('thinking');
    expect(resolveBotMotionState({ running: true, executing: true })).toBe('executing');
  });
});

describe('BotTaskRecord to motion mapping', () => {
  const ids = ['alpha', 'alpha-card'];
  it('maps each ledger shape onto its optical signal', () => {
    expect(botTaskMotionSignals([], ids)).toEqual({
      awaitingApproval: false,
      overnight: false,
      executing: false,
      delivered: false,
    });
    expect(botTaskMotionSignals([task()], ids).executing).toBe(true);
    expect(botTaskMotionSignals([task({ status: 'queued' })], ids).executing).toBe(false);
    expect(botTaskMotionSignals([task({ tier: 'overnight' })], ids)).toMatchObject({
      overnight: true,
      executing: false,
    });
    expect(botTaskMotionSignals([approvalTask()], ids).awaitingApproval).toBe(true);
    expect(botTaskMotionSignals([deliveredTask()], ids).delivered).toBe(true);
    expect(
      botTaskMotionSignals(
        [deliveredTask({ delivery: { ...deliveredTask().delivery!, acknowledgedAt: 9 } })],
        ids
      ).delivered
    ).toBe(false);
  });

  it('ignores tasks owned by other Bots and matches either identifier', () => {
    expect(botTaskMotionSignals([task({ botId: 'beta' })], ids).executing).toBe(false);
    expect(botTaskMotionSignals([task({ botId: 'alpha-card' })], ids).executing).toBe(true);
  });

  it('folds tasks into the conversation state with the shared priority', () => {
    const run = (conversation: BotMotionState, tasks: BotTaskRecord[]) =>
      botCombinedMotionState(conversation, tasks, ids);
    expect(run('idle', [])).toBe('idle');
    expect(run('idle', [deliveredTask()])).toBe('delivered');
    expect(run('thinking', [deliveredTask()])).toBe('thinking');
    expect(run('thinking', [task()])).toBe('executing');
    expect(run('idle', [task({ tier: 'overnight' })])).toBe('overnight');
    expect(run('executing', [task({ tier: 'overnight' })])).toBe('overnight');
    expect(run('idle', [task({ tier: 'overnight' }), approvalTask()])).toBe('awaiting-approval');
    expect(run('error', [approvalTask()])).toBe('error');
    expect(run('collaborating', [])).toBe('collaborating');
  });
});

describe('BotOrb states and object portraits', () => {
  it.each([
    ['thinking', 'Thinking', 'observe'],
    ['executing', 'Executing tools', 'act'],
    ['awaiting-approval', 'Awaiting approval', 'hold'],
    ['collaborating', 'Collaborating', 'act'],
    ['overnight', 'In custody', 'hold'],
    ['delivered', 'Result ready', 'act'],
    ['error', 'Error', 'hold'],
  ] as const)('renders %s with its gesture and accessible status', (state, label, pose) => {
    saveBotAppearance('alpha', { persona: 'desk-bell' });
    const { container } = render(<BotOrb slug="alpha" motionState={state} language="en" />);
    expect(screen.getByRole('status', { name: label })).toBeTruthy();
    expect(container.querySelector('.bot-orb')?.getAttribute('data-motion-state')).toBe(state);
    expect(
      container.querySelector('[data-object-companion="desk-bell"]')?.getAttribute('data-pose')
    ).toBe(pose);
  });

  it.each(['astral', 'iris', 'helix', 'companion'])(
    'renders the assigned object for a saved %s shape',
    (shape) => {
      localStorage.setItem(
        'oria:bot-appearance:v1',
        JSON.stringify({ 'profile:alpha': { shape } })
      );
      const { container } = render(<BotOrb slug="alpha" language="en" />);
      expect(
        container
          .querySelector('.bot-orb [data-object-companion]')
          ?.getAttribute('data-object-companion')
      ).toBe(defaultObjectCompanion('alpha'));
      expect(container.querySelectorAll('.bot-orb svg')).toHaveLength(1);
    }
  );

  it('changes pose on the same figure when a caller toggles running', () => {
    const { container, rerender } = render(<BotOrb slug="alpha" language="en" />);
    const portrait = container.querySelector('[data-object-companion]')!;
    expect(portrait.getAttribute('data-pose')).toBe('rest');
    rerender(<BotOrb slug="alpha" running language="en" />);
    expect(container.querySelector('[data-object-companion]')).toBe(portrait);
    expect(portrait.getAttribute('data-pose')).toBe('observe');
  });
});

function controller(id: string, over: Partial<BotShellController> = {}): BotShellController {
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
    activeSessionId: `${id}-session`,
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
    ...over,
  };
}
const input = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const confirmCustody = async (tier?: 'long-running' | 'overnight') => {
  await screen.findByText('Ready for Custody Mode');
  if (tier === 'overnight') {
    fireEvent.click(screen.getByRole('radio', { name: /Overnight/ }));
  } else if (tier === 'long-running') {
    fireEvent.click(screen.getByRole('radio', { name: /Standard/ }));
  }
  fireEvent.click(screen.getByRole('button', { name: 'Start custody' }));
};

describe('BotConversationPane natural-language task routing', () => {
  it('preserves the configured CLI workspace and permissions for hosted tasks', async () => {
    writeBotBackendConfig('alpha', {
      engine: 'codex-cli',
      cwd: '/tmp/bot-workspace',
      permissionMode: 'workspace-write',
    });
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    type('run in background');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await confirmCustody('long-running');
    await waitFor(() => expect(ledger.create).toHaveBeenCalledTimes(1));
    expect(ledger.create).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: 'alpha',
        backend: 'codex-cli',
        cwd: '/tmp/bot-workspace',
        metadata: expect.objectContaining({
          profileId: 'alpha',
          submissionId: expect.any(String),
          custodyMode: true,
          permissionMode: 'workspace-write',
          botPermissionPosture: 'autonomous',
        }),
      })
    );
  });

  it('has no manual task-mode capsule and keeps the normal send path for short prompts', async () => {
    const c = controller('alpha');
    render(<BotConversationPane language="en" controller={c} />);
    expect(document.querySelector('[data-bot-dispatch-mode-group]')).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    type('hello');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(c.sendPrompt).toHaveBeenCalledWith('hello', []));
    expect(ledger.create).not.toHaveBeenCalled();
    await waitFor(() => expect(input().value).toBe(''));
  });

  it.each([
    ['  请后台执行这次审计  ', '请后台执行这次审计', 'long-running', false],
    ['今晚后台跑一下全部测试', '今晚后台跑一下全部测试', 'overnight', true],
  ] as const)(
    'dispatches %j to the task ledger only after confirming the Custody Launch Card',
    async (text, prompt, tier, overnight) => {
      const c = controller('alpha');
      render(<BotConversationPane language="en" controller={c} />);
      type(text);
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(ledger.create).not.toHaveBeenCalled();
      expect(c.sendPrompt).not.toHaveBeenCalled();
      await confirmCustody();
      await waitFor(() => expect(ledger.create).toHaveBeenCalledTimes(1));
      expect(ledger.create).toHaveBeenCalledWith(
        expect.objectContaining({
          botId: 'alpha',
          backend: 'oriaCore',
          prompt,
          tier,
          overnight,
          metadata: expect.objectContaining({ custodyMode: true }),
        })
      );
      expect(c.sendPrompt).not.toHaveBeenCalled();
      await screen.findByText(/Custody started/);
      await waitFor(() => expect(input().value).toBe(''));
    }
  );

  it('keeps a negated background request in chat and never dispatches it', async () => {
    const c = controller('alpha');
    render(<BotConversationPane language="en" controller={c} />);
    type('不要后台执行，只解释方案。');
    expect(document.querySelector('[data-bot-dispatch-suggestion]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(c.sendPrompt).toHaveBeenCalledWith('不要后台执行，只解释方案。', [])
    );
    expect(ledger.create).not.toHaveBeenCalled();
  });

  it('keeps a delayed custody task scoped to the Bot that submitted it', async () => {
    let finish!: (value: BotTaskRecord) => void;
    ledger.create.mockReturnValueOnce(
      new Promise<BotTaskRecord>((resolve) => {
        finish = resolve;
      })
    );
    const alpha = controller('alpha');
    const view = render(<BotConversationPane language="en" controller={alpha} />);
    type('run in background');
    fireEvent.keyDown(input(), { key: 'Enter' });
    await confirmCustody('long-running');
    await waitFor(() => expect(ledger.create).toHaveBeenCalledOnce());
    view.rerender(<BotConversationPane language="en" controller={controller('beta')} />);
    type('a separate message');
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false);
    await act(async () => finish(task({ metadata: { custodyMode: true } })));
    expect(screen.queryByText(/Custody started/)).toBeNull();
  });

  it('keeps the launch card open and reports an error when the ledger rejects the task', async () => {
    ledger.create.mockResolvedValue(undefined);
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    type('run overnight please');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await confirmCustody('overnight');
    expect(
      (await screen.findAllByRole('alert')).some((node) =>
        node.textContent?.includes('Could not start custody')
      )
    ).toBe(true);
    expect(screen.getByText('Ready for Custody Mode')).toBeTruthy();
  });

  it.each([false, true])(
    'opens custody confirmation when idle or queues live follow-up while replying=%s',
    async (running) => {
      render(<BotConversationPane language="en" controller={controller('alpha', { running })} />);
      type('run in background');
      fireEvent.keyDown(input(), { key: 'Enter' });
      if (running) {
        await waitFor(() => expect(input().value).toBe(''));
        expect(screen.getByText('run in background')).toBeTruthy();
        expect(ledger.create).not.toHaveBeenCalled();
      } else {
        await confirmCustody('long-running');
        await waitFor(() => expect(ledger.create).toHaveBeenCalled());
      }
    }
  );
});

describe('classifyBotPromptTier', () => {
  it.each([
    ['过夜跑完', 'overnight'],
    ['帮我挂一晚', 'overnight'],
    ['明天早上收结果', 'overnight'],
    ['please run overnight', 'overnight'],
    ['do it while I sleep', 'overnight'],
    ['这是长线任务', 'long-running'],
    ['跑完告诉我', 'long-running'],
    ['批量迁移所有文件', 'long-running'],
    ['run in background', 'long-running'],
    ['Long-running job', 'long-running'],
    ['你好', 'short'],
    ['解释一下这段代码', 'short'],
    ['', 'short'],
  ] as const)('%j → %s', (text, tier) => {
    expect(classifyBotPromptTier(text).tier).toBe(tier);
  });
});

describe('normalizeProfileId', () => {
  it('treats default, empty and nullish profiles as the same Chief profile', () => {
    for (const value of ['default', 'Default', '', '  ', null, undefined])
      expect(normalizeProfileId(value)).toBeNull();
    expect(normalizeProfileId('alpha')).toBe('alpha');
    expect(normalizeProfileId('default')).toBe(normalizeProfileId(null));
  });
});

describe('BotConversationPane active task strip', () => {
  it('shows only this Bot’s live, approval and unsigned tasks with quick actions', async () => {
    installLedger([
      task({ id: 'live', title: 'Alpha live' }),
      approvalTask({ title: 'Needs approval' }),
      deliveredTask({ title: 'Ready result' }),
      task({ id: 'other', botId: 'beta', title: 'Beta task' }),
      task({ id: 'done', status: 'completed', title: 'Finished' }),
    ]);
    const c = controller('alpha');
    render(<BotConversationPane language="en" controller={c} />);
    const strip = await screen.findByLabelText('当前 Bot 任务');
    expect(strip.textContent).toContain('Alpha live');
    expect(strip.textContent).toContain('Needs approval');
    expect(strip.textContent).toContain('Ready result');
    expect(strip.textContent).not.toContain('Beta task');
    expect(strip.textContent).not.toContain('Finished');
    // 先查看再批准：任务条不再提供一键盲批。
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'View request' })));
    expect(ledger.resolveApproval).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: /^Approve this step · / }))
    );
    expect(ledger.resolveApproval).toHaveBeenCalledWith('a1', 'ap', 'approved', undefined);
    fireEvent.click(screen.getByRole('button', { name: 'View result' }));
    expect(ledger.acknowledge).not.toHaveBeenCalled();
    const detail = screen.getByRole('dialog', { name: 'Task result' });
    expect(within(detail).getByText('Ready result')).toBeTruthy();
    await act(async () =>
      fireEvent.click(within(detail).getByRole('button', { name: 'Mark as received' }))
    );
    expect(ledger.acknowledge).toHaveBeenCalledWith('d1');
    fireEvent.click(screen.getByRole('button', { name: 'Task queue and schedules' }));
    expect(c.setDrawerTab).toHaveBeenCalledWith('tasks');
  });

  it('keeps group approvals out of the private strip and offers a named view entry', async () => {
    installLedger([
      task({
        id: 'grp',
        botId: 'alpha',
        groupId: 'room-a',
        status: 'awaiting_approval',
        title: 'Group copy',
        approvals: [
          { id: 'gap', kind: 'command', summary: 'copy list', risk: 'normal', requestedAt: 1 },
        ],
      }),
    ]);
    const c = controller('alpha', {
      allCards: [
        {
          id: 'room-a',
          sessionId: 'room-a',
          profile: null,
          displayName: 'A 组',
          subtitle: '',
          updatedAt: null,
          running: false,
          kind: 'group',
          linkedSessionCount: 1,
          linkedRoutineCount: 0,
        },
      ] as unknown as BotShellController['allCards'],
    });
    render(<BotConversationPane language="en" controller={c} />);
    const strip = await screen.findByLabelText('当前 Bot 任务');
    // 私聊看不到群任务本体，更不能就地批准。
    expect(strip.textContent).not.toContain('Group copy');
    expect(screen.queryByRole('button', { name: /^Approve this step · / })).toBeNull();
    // 跨群事项只给出带群名的「查看请求」。
    expect(strip.textContent).toContain('A 组');
    fireEvent.click(within(strip).getByRole('button', { name: 'View request' }));
    expect(within(strip).getByRole('button', { name: /^Approve this step · / })).toBeTruthy();
    expect(ledger.resolveApproval).not.toHaveBeenCalled();
  });

  it('renders nothing when the Bot has no relevant tasks', async () => {
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    await waitFor(() => expect(ledger.list).toHaveBeenCalled());
    expect(screen.queryByLabelText('当前 Bot 任务')).toBeNull();
  });

  it('drives the header orb from ledger tasks', async () => {
    installLedger([task({ tier: 'overnight' })]);
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    await waitFor(() =>
      expect(
        document.querySelector('.bot-header .bot-orb')?.getAttribute('data-motion-state')
      ).toBe('overnight')
    );
  });
});

describe('reusable task approval card', () => {
  function twoApprovalTask() {
    return task({
      id: 'a1',
      status: 'awaiting_approval',
      title: 'Two requests',
      approvals: [
        {
          id: 'ap1',
          kind: 'command',
          summary: 'copy list to A',
          operation: 'cp list.txt a/',
          risk: 'normal',
          requestedAt: 1,
        },
        {
          id: 'ap2',
          kind: 'command',
          summary: 'copy list to B',
          operation: 'cp list.txt b/',
          risk: 'normal',
          requestedAt: 2,
        },
      ],
    });
  }

  it('shows source, target and operation before anything is submitted', async () => {
    installLedger([twoApprovalTask()]);
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    await screen.findByLabelText('当前 Bot 任务');
    fireEvent.click(screen.getAllByRole('button', { name: 'View request' })[0]);
    const card = document.querySelector('[data-bot-task-approval-card]')!;
    expect(card.getAttribute('data-task-id')).toBe('a1');
    expect(card.getAttribute('data-approval-id')).toBe('ap1');
    expect(card.textContent).toContain('From alpha requests');
    expect(card.textContent).toContain('1-time authorization');
    expect(card.textContent).toContain('cp list.txt a/');
    expect(ledger.resolveApproval).not.toHaveBeenCalled();
  });

  it('binds each decision to one taskId+approvalId and never auto-advances', async () => {
    installLedger([twoApprovalTask()]);
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    await screen.findByLabelText('当前 Bot 任务');
    fireEvent.click(screen.getAllByRole('button', { name: 'View request' })[0]);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: /^Approve this step · / }))
    );
    expect(ledger.resolveApproval).toHaveBeenCalledWith('a1', 'ap1', 'approved', undefined);
    expect(ledger.resolveApproval).toHaveBeenCalledTimes(1);
    // 决定后收成单行回执，点击不会沿用到下一条 ap2。
    expect(document.querySelector('[data-bot-approval-receipt]')?.textContent).toContain(
      'Approved'
    );
    expect(screen.queryByRole('button', { name: /^Approve this step · / })).toBeNull();
  });

  it('distinguishes rejecting one step from rejecting and pausing the task', async () => {
    installLedger([twoApprovalTask()]);
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    await screen.findByLabelText('当前 Bot 任务');
    fireEvent.click(screen.getAllByRole('button', { name: 'View request' })[0]);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: /^Reject this step · / }))
    );
    expect(ledger.resolveApproval).toHaveBeenCalledWith('a1', 'ap1', 'rejected', {
      onReject: 'resume',
    });
    // 另一条请求必须重新查看、重新决定。
    fireEvent.click(screen.getAllByRole('button', { name: 'View request' })[1]);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: /^Reject and pause · / }))
    );
    expect(ledger.resolveApproval).toHaveBeenCalledWith('a1', 'ap2', 'rejected', {
      onReject: 'pause',
    });
  });

  it('treats an already-resolved request as stale without resubmitting', async () => {
    installLedger([approvalTask()]);
    ledger.resolveApproval.mockRejectedValueOnce(
      new Error('Approval ap was already approved in another window.')
    );
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    await screen.findByLabelText('当前 Bot 任务');
    fireEvent.click(screen.getByRole('button', { name: 'View request' }));
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: /^Approve this step · / }))
    );
    expect(ledger.resolveApproval).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-bot-approval-receipt]')?.textContent).toContain(
      'already expired or was handled'
    );
  });
});

describe('per-Bot draft persistence', () => {
  it('restores each Bot’s unsent draft after switching away and back', async () => {
    const alpha = controller('alpha');
    const beta = controller('beta');
    const view = (c: BotShellController) => (
      <BotConversationPane key={c.selectedBot?.id} language="en" controller={c} />
    );
    const { rerender } = await act(async () => render(view(alpha)));
    type('alpha draft');
    await act(async () => rerender(view(beta)));
    expect(input().value).toBe('');
    type('beta draft');
    await act(async () => rerender(view(alpha)));
    expect(input().value).toBe('alpha draft');
    await act(async () => rerender(view(beta)));
    expect(input().value).toBe('beta draft');
  });

  it('mirrors drafts into sessionStorage and clears them after a successful send', async () => {
    const c = controller('alpha');
    render(<BotConversationPane language="en" controller={c} />);
    type('persist me');
    const stored = () =>
      Object.keys(sessionStorage)
        .filter((key) => key.includes('bot-draft'))
        .map((key) => sessionStorage.getItem(key));
    expect(stored()).toEqual(['persist me']);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(c.sendPrompt).toHaveBeenCalled());
    await waitFor(() => expect(stored()).toEqual([]));
  });
});

describe('BotInfoDrawer unsaved-changes protection', () => {
  function drawer(setDrawerTab = vi.fn()) {
    const c = controller('alpha', { drawerTab: 'settings', setDrawerTab });
    const onClose = vi.fn();
    const navigationRef = { current: null as ((tab: 'tasks' | null) => void) | null };
    render(
      <>
        <button onClick={() => navigationRef.current?.('tasks')}>动态</button>
        <BotInfoDrawer
          language="zh"
          controller={c}
          onClose={onClose}
          navigationRef={navigationRef}
        />
      </>
    );
    return { setDrawerTab, onClose };
  }

  it('shows the banner and asks before switching panels', async () => {
    const discard = vi.fn();
    (globalThis as { __discard?: () => void }).__discard = discard;
    const { setDrawerTab } = drawer();
    expect((await screen.findByText(/有未保存改动/)).getAttribute('role')).toBe('status');
    fireEvent.click(screen.getByRole('button', { name: '动态' }));
    expect(setDrawerTab).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(setDrawerTab).not.toHaveBeenCalled();
    expect(dialog.isConnected).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '动态' }));
    fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }));
    expect(discard).toHaveBeenCalled();
    expect(setDrawerTab).toHaveBeenCalledWith('tasks');
  });

  it('asks before closing and only closes after discarding', async () => {
    const { onClose } = drawer();
    await screen.findByText(/有未保存改动/);
    // 右侧边栏不再有关闭按钮，通过 Escape 键触发关闭
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('BotShell Cmd/Ctrl+Shift+T task drawer shortcut', () => {
  async function mountShell() {
    const session: BotSession = {
      sessionId: 'alpha-session',
      storedSessionId: 'alpha-session',
      profile: 'alpha',
      title: 'Alpha conversation',
      updatedAt: '2026-11-28',
      parentSessionId: null,
      pinned: false,
      source: 'desktop',
      archived: false,
      semanticArchive: null,
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
    };
    const oriaCore: BotOriaCoreApi = {
      listProfiles: vi.fn(async () => ['alpha']),
      getProfileCatalog: vi.fn(async () => ({
        activeProfile: 'alpha',
        profiles: [
          {
            profile: 'alpha',
            name: 'Alpha',
            isDefault: false,
            path: '',
            gatewayRunning: false,
            model: null,
            provider: null,
            skillCount: 0,
            description: '',
            descriptionAuto: false,
          },
        ],
      })),
      listSessions: vi.fn(async () => [session]),
      getHistory: vi.fn(async () => []),
      activateSession: vi.fn(async () => {}),
      createSession: vi.fn(async () => session),
      submitPrompt: vi.fn(async () => ({ accepted: true as const })),
      onEvent: vi.fn(() => () => {}),
    };
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { oriaCore, botTaskLedger: ledger },
    });
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('button', { name: 'Select Bot Alpha' });
  }
  const drawer = () => screen.queryByRole('complementary', { name: 'Activity' });
  const floatingEntry = () => document.querySelector('.bot-task-entry');

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
  ])('toggles the task inbox with %s+Shift+T', async (_name, mods) => {
    await mountShell();
    expect(floatingEntry()).toBeNull();
    expect(screen.queryByRole('button', { name: '任务队列' })).toBeNull();
    expect(drawer()).toBeNull();
    act(() => {
      fireEvent.keyDown(window, { key: 'T', code: 'KeyT', shiftKey: true, ...mods });
    });
    expect(drawer()).toBeTruthy();
    // Two unified drawer segments plus the four supervision filters.
    expect(within(drawer()!).getAllByRole('tab')).toHaveLength(6);
    expect(
      within(drawer()!).getByRole('tab', { name: 'Settings' }).getAttribute('aria-selected')
    ).toBe('false');
    act(() => {
      fireEvent.keyDown(window, { key: 'T', code: 'KeyT', shiftKey: true, ...mods });
    });
    expect(drawer()).toBeNull();
  });

  it('works while typing in the composer and ignores unrelated chords', async () => {
    await mountShell();
    const box = await screen.findByRole('textbox', { name: 'Message' });
    act(() => box.focus());
    fireEvent.keyDown(box, { key: 'T', code: 'KeyT', shiftKey: true, ctrlKey: true });
    expect(drawer()).toBeTruthy();
    fireEvent.keyDown(box, { key: 'T', code: 'KeyT', shiftKey: true, ctrlKey: true });
    fireEvent.keyDown(window, { key: 't', code: 'KeyT', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'T', code: 'KeyT', shiftKey: true });
    fireEvent.keyDown(window, {
      key: 'T',
      code: 'KeyT',
      shiftKey: true,
      ctrlKey: true,
      altKey: true,
    });
    expect(drawer()).toBeNull();
  });
});

describe('BotInfoDrawer task inbox', () => {
  const tasksController = (over: Partial<BotTasksController> = {}) =>
    ({
      tasks: [],
      activeTasks: [],
      unacknowledgedCount: 3,
      error: null,
      createTask: vi.fn(),
      pauseTask: vi.fn(),
      resumeTask: vi.fn(),
      cancelTask: vi.fn(),
      resolveApproval: vi.fn(),
      acknowledgeTask: vi.fn(),
      loadEvents: vi.fn(),
      ...over,
    }) as unknown as BotTasksController;

  it('renders only supervision filters without settings or manual creation', () => {
    const c = controller('alpha', { drawerTab: 'tasks' });
    render(
      <BotInfoDrawer
        language="zh"
        controller={c}
        onClose={vi.fn()}
        tasksController={tasksController()}
      />
    );
    expect(screen.getByRole('complementary', { name: '动态' })).toBeTruthy();
    // The 设置 segment exists but stays unselected; no settings form is rendered.
    expect(screen.getByRole('tab', { name: '设置' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('tab', { name: /^全部/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^待回收/ })).toBeTruthy();
    expect(screen.getByText('暂无任务')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /新建长线/ })).toBeNull();
  });
});

describe('BotConversationPane voice button', () => {
  let originalSettings: ReturnType<typeof useAppStore.getState>['settings'];
  beforeEach(() => {
    originalSettings = useAppStore.getState().settings;
  });
  afterEach(() => {
    act(() => useAppStore.setState({ settings: originalSettings }));
  });

  it('opens Voice Settings when dictation is disabled', async () => {
    useAppStore.setState((state) => ({
      settings: { ...state.settings, voiceDictationEnabled: false },
    }));
    await act(async () =>
      render(<BotConversationPane language="zh" controller={controller('alpha')} />)
    );
    const button = document.querySelector<HTMLButtonElement>('[data-bot-voice-toggle]')!;
    expect(button.disabled).toBe(false);
    const openSettings = vi.fn();
    window.addEventListener('oria:open-voice-dictation-settings', openSettings, { once: true });
    fireEvent.click(button);
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it('starts listening through the native bridge and surfaces bridge errors', async () => {
    useAppStore.setState((state) => ({
      settings: { ...state.settings, voiceDictationEnabled: true, voiceTranscriptionEndpoint: '' },
    }));
    const start = vi.fn(async () => ({ ok: false as const, error: 'mic denied' }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { voiceInput: { isAvailable: async () => true, start }, botTaskLedger: ledger },
    });
    render(<BotConversationPane language="en" controller={controller('alpha')} />);
    const button = document.querySelector<HTMLButtonElement>('[data-bot-voice-toggle]')!;
    fireEvent.click(button);
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect((await screen.findByRole('alert')).textContent).toContain('mic denied');
  });

  it.each([
    ['replying', { running: true }, /reply|respond|回复|运行/i],
    [
      'loading without a confirmed conversation',
      { loading: true, activeSessionId: null },
      /load|加载/i,
    ],
  ] as const)(
    'keeps the microphone clickable while %s and explains its state',
    async (_state, patch, message) => {
      useAppStore.setState((state) => ({
        settings: { ...state.settings, voiceDictationEnabled: true },
      }));
      render(<BotConversationPane language="en" controller={controller('alpha', patch)} />);
      const button = screen.getByRole('button', { name: 'Start dictation' });
      expect(button).toHaveProperty('disabled', false);
      fireEvent.click(button);
      expect((await screen.findByRole('alert')).textContent).toMatch(message);
    }
  );
});
