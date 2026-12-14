import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BotTaskLedgerChange,
  BotTaskRecord,
} from '../../electron/modules/bot-task-ledger/types';
import {
  BotConversationPane,
  botComposerDrafts,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import { BotCustodyProgressCard } from '../../src/modules/bot-shell/components/BotCustodyCards';
import {
  formatDuration,
  formatTierLabel,
} from '../../src/modules/bot-shell/components/BotTaskDeliveryCard';
import { BotTaskQueuePanel } from '../../src/modules/bot-shell/components/BotTaskInboxDrawer';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import {
  readBotCustodyRetryPreset,
  resolveBotCustodyMaxRetries,
  writeBotCustodyRetryPreset,
} from '../../src/modules/bot-shell/model/botCustodySettings';
import { dismissBotGuidedOnboarding } from '../../src/modules/bot-shell/model/botGuidedOnboarding';
import { detectBotCustodyIntent } from '../../src/modules/bot-shell/model/botPromptRouter';

function makeController(
  id: string,
  profile: string | null,
  displayName: string,
  allCards?: BotShellController['allCards']
): BotShellController {
  const card = {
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
  const cards = allCards ?? [card];
  return {
    selectedBot: card,
    cards,
    allCards: cards,
    totalBots: cards.length,
    selectedProfile: profile,
    activeSessionId: `${id}-session`,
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
      messages: [{ id: 'm1', role: 'assistant', text: '之前我们已经定位到了报错模块。' }],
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
  };
}

function createInteractiveLedgerMock() {
  const tasks = new Map<string, BotTaskRecord>();
  const listeners = new Set<(change: BotTaskLedgerChange) => void>();
  let seq = 0;

  const publish = (task: BotTaskRecord) => {
    const next = { ...task, eventSeq: task.eventSeq + 1, updatedAt: Date.now() };
    tasks.set(next.id, next);
    const change: BotTaskLedgerChange = {
      event: {
        seq: next.eventSeq,
        taskId: next.id,
        type: 'task.transitioned',
        at: next.updatedAt,
        status: next.status,
      },
      task: next,
    };
    listeners.forEach((cb) => cb(change));
    return next;
  };

  const api = {
    create: vi.fn(
      async (
        input: Parameters<NonNullable<Window['electronAPI']['botTaskLedger']>['create']>[0]
      ) => {
        const now = Date.now();
        const tier = input.tier ?? (input.overnight ? 'overnight' : 'long-running');
        return publish({
          id: `task-${++seq}`,
          botId: input.botId,
          sessionId: input.sessionId,
          title: input.title ?? input.prompt.slice(0, 80),
          prompt: input.prompt,
          tier,
          backend: input.backend,
          status: 'running',
          budget: { maxDurationMs: 6 * 3600_000, maxRetries: 5, checkpointIntervalMs: 300_000 },
          createdAt: now,
          startedAt: now,
          updatedAt: now,
          retryCount: 0,
          checkpoint: {
            phase: 1,
            summary: '正在分析目标与改动面',
            attemptedPaths: [],
            updatedAt: now,
          },
          approvals: [],
          tokenUsage: { input: 0, output: 0, total: 0 },
          eventSeq: 0,
          metadata: input.metadata,
        });
      }
    ),
    list: vi.fn(async () => [...tasks.values()]),
    get: vi.fn(async (id: string) => tasks.get(id)),
    events: vi.fn(async () => []),
    pause: vi.fn(async (id: string) => {
      const current = tasks.get(id)!;
      return publish({ ...current, status: 'paused', resumeReason: 'user_paused' });
    }),
    resume: vi.fn(async (id: string) => {
      const current = tasks.get(id)!;
      return publish({ ...current, status: 'running' });
    }),
    steer: vi.fn(async (id: string, text: string) => {
      const current = tasks.get(id)!;
      const updated = publish({
        ...current,
        resumeHint: current.resumeHint ? `${current.resumeHint}\n${text}` : text,
      });
      return { task: updated, deliveredLive: true };
    }),
    cancel: vi.fn(async (id: string) => {
      const current = tasks.get(id)!;
      return publish({ ...current, status: 'cancelled', finishedAt: Date.now() });
    }),
    resolveApproval: vi.fn(async (id: string) => tasks.get(id)!),
    acknowledge: vi.fn(async (id: string) => {
      const current = tasks.get(id)!;
      return publish({
        ...current,
        delivery: current.delivery
          ? { ...current.delivery, acknowledgedAt: Date.now() }
          : undefined,
      });
    }),
    onChanged: vi.fn((cb: (change: BotTaskLedgerChange) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }),
    completeTask(id: string, summary: string, artifacts: string[] = []) {
      const current = tasks.get(id)!;
      const now = Date.now();
      return publish({
        ...current,
        status: 'completed',
        finishedAt: now,
        delivery: {
          summary,
          artifacts,
          deliveredAt: now,
          oracleReceipt: { state: 'verified', summary: '测试全绿', checkedAt: now },
        },
      });
    },
  };

  return api;
}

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

describe('Calibrated Custody Mode semantic intent detector', () => {
  it.each([
    ['我睡觉去了，你帮我把登录模块的测试全部修完', 'overnight', 'away-delegation'],
    ['人不在，你盯着做完', 'long-running', 'away-delegation'],
    ['我睡觉去了，你帮我排查一下为什么登录报错并把单测全部修完', 'overnight', 'away-delegation'],
    ['我去吃饭了，你盯着把这份周报整理完', 'long-running', 'away-delegation'],
    ['我去健身了，回来前把这批 PR 评论处理完', 'long-running', 'away-delegation'],
    ['开启托管模式，帮我排查并修复全仓类型错误', 'long-running', 'explicit-custody'],
    ['进入托管模式：排查为什么内存持续上涨并给出修复', 'long-running', 'explicit-custody'],
    ['自动帮我开启数据清洗长线任务', 'long-running', 'explicit-custody'],
    ['一直修到所有单元测试全绿为止', 'long-running', 'iterative-goal'],
    ['挂机跑到完成，把这套回归脚本修稳', 'long-running', 'iterative-goal'],
    ['今晚挂一晚帮我把依赖升级做完', 'overnight', 'overnight'],
    ['今晚后台跑完全量安全扫描，确认一下是否还有漏报', 'overnight', 'overnight'],
    ['/goal 修复鉴权刷新竞态并验证通过', 'long-running', 'explicit-custody'],
    [
      'I am going to sleep, please finish refactoring the auth module',
      'overnight',
      'away-delegation',
    ],
  ] as const)('detects %j as %s (%s)', (text, tier, category) => {
    const result = detectBotCustodyIntent(text);
    expect(result).not.toBeNull();
    expect(result?.recommendedTier).toBe(tier);
    expect(result?.category).toBe(category);
  });

  it.each([
    '我睡觉去了，晚安',
    '我去吃饭了，一会儿回来',
    '我去开会了',
    '今天不回家过夜了',
    '帮我看看这个酒店过夜账单金额对不对',
    '托管模式是什么？',
    '怎么开启自动模式？',
    '不要开启托管模式，直接告诉我思路',
    '不用挂一晚，先聊两句',
    '帮我写一个导出 CSV 的脚本',
    '帮我查一下为什么登录报错',
    '文档里提到的「过夜托管」怎么翻译比较好',
    '用户反馈说他说了‘开启托管模式’但卡片没弹，帮我查下原因',
    '昨晚挂一晚跑的构建失败了，帮我看下报错原因',
    'Yesterday the overnight job crashed with OOM, explain the stack trace',
    '帮我写一段关于长线任务断电恢复的架构说明文档',
    '给这个异步执行函数补两条单元测试',
    '下面是我复制的报错日志：\n[ERROR] background task failed after 8 retries\n帮我解释这行日志的意思',
    '```ts\n// run overnight\n```',
  ])('stays silent for casual, negated, questioning, quoted, past or short prompt: %j', (text) => {
    expect(detectBotCustodyIntent(text)).toBeNull();
  });

  it('remains linear-time (no ReDoS) on 50KB pathological unclosed quotes', () => {
    const pathological = '「'.repeat(10_000) + '"'.repeat(10_000) + 'a'.repeat(30_000);
    const start = performance.now();
    expect(detectBotCustodyIntent(pathological)).toBeNull();
    expect(performance.now() - start).toBeLessThan(100);
  });
});

describe('Bot Custody Mode end-to-end UI flow', () => {
  it('runs the full 4-state loop with native attachments, shared session, live steer, pause/resume, and closing report', async () => {
    const ledger = createInteractiveLedgerMock();
    const sha = 'sha256:' + 'c'.repeat(64);
    Object.assign(window.electronAPI, {
      botTaskLedger: ledger,
      filesystem: {
        saveClipboardFile: vi.fn(async () => ({ success: true, attachmentId: sha })),
      },
    });

    const c = makeController('engineer', 'engineer', '工程师');
    render(<BotConversationPane language="zh" controller={c} />);

    // State 1: Zero-button default composer (no 3-mode selector bar)
    expect(document.querySelector('[data-bot-dispatch-mode-group]')).toBeNull();

    // Attach a file natively AND type an away-delegation message
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    fireEvent.change(picker, {
      target: { files: [new File(['log body'], 'error.log', { type: 'text/plain' })] },
    });
    await screen.findByText('error.log');

    const composer = screen.getByRole('textbox', { name: '消息' }) as HTMLTextAreaElement;
    fireEvent.change(composer, {
      target: { value: '我睡觉去了，你帮我把 error.log 的报错全部修完' },
    });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    // State 2: Launch Card appears with overnight preselected & attachment preserved
    await screen.findByText('准备进入托管模式');
    expect(screen.getByText(/附带 1 个附件，将原生带入本次托管/)).toBeTruthy();
    expect((screen.getByRole('radio', { name: /过夜托管/ }) as HTMLInputElement).checked).toBe(
      true
    );

    // Cancel must restore draft + attachment cleanly (AGENTS.md)
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByText('准备进入托管模式')).toBeNull();
    expect(composer.value).toBe('我睡觉去了，你帮我把 error.log 的报错全部修完');
    expect(screen.getByText('error.log')).toBeTruthy();

    // Trigger again, confirm no dangling criteria textbox by default, then expand & fill criteria
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText('准备进入托管模式');
    expect(screen.queryByRole('textbox', { name: '补充验收标准（选填）' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '补充验收条件（选填）' }));
    fireEvent.change(screen.getByRole('textbox', { name: '补充验收标准（选填）' }), {
      target: { value: '所有单测通过' },
    });
    fireEvent.click(screen.getByRole('button', { name: '开始托管' }));

    await waitFor(() => expect(ledger.create).toHaveBeenCalledTimes(1));
    expect(ledger.create).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: 'engineer',
        sessionId: 'engineer-session',
        tier: 'overnight',
        overnight: true,
        prompt: expect.stringContaining('验收标准：所有单测通过'),
        metadata: expect.objectContaining({
          custodyMode: true,
          attachmentIds: [sha],
        }),
      })
    );

    // State 3: Exclusive Custody Active (header badge, progress card, steer/pause/stop composer)
    await screen.findByText('托管中');
    expect(document.querySelector('[data-custody-progress-card]')).toBeTruthy();
    expect(composer.placeholder).toContain('实时纠偏');

    // Soft Steer does NOT interrupt task
    fireEvent.change(composer, { target: { value: '别改动配置文件' } });
    fireEvent.click(screen.getByRole('button', { name: '纠偏' }));
    await waitFor(() => expect(ledger.steer).toHaveBeenCalledWith('task-1', '别改动配置文件'));
    expect(await screen.findByText(/已实时注入纠偏指令/)).toBeTruthy();
    expect(screen.getByText('别改动配置文件')).toBeTruthy();

    // Hard Pause releases composer back to chat + shows paused bar
    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    await waitFor(() => expect(ledger.pause).toHaveBeenCalledWith('task-1', 'user_paused'));
    expect(await screen.findByText(/托管已暂停，当前可正常对话/)).toBeTruthy();

    // Resume custody from paused bar
    const pausedBar = document.querySelector<HTMLElement>('[data-custody-paused-bar]')!;
    fireEvent.click(within(pausedBar).getByRole('button', { name: '继续托管' }));
    await waitFor(() => expect(ledger.resume).toHaveBeenCalledWith('task-1'));
    await screen.findByText('托管中');

    // State 4: Completion Report Card renders in timeline + returns smoothly to chat
    await act(async () => {
      ledger.completeTask('task-1', '已彻底修复鉴权刷新竞态，全量测试通过。', [
        'src/auth/tokenRefresh.ts',
      ]);
    });

    await screen.findByText('托管完成汇报');
    expect(screen.getByText('已彻底修复鉴权刷新竞态，全量测试通过。')).toBeTruthy();
    expect(screen.queryByText('托管中')).toBeNull();
    expect(screen.queryByRole('button', { name: '基于结果继续聊' })).toBeNull();
    // Unified stage execution card folds cleanly into completed receipt (zero native <details>)
    const reportCard = document.querySelector<HTMLElement>('[data-custody-report-card]')!;
    expect(reportCard.querySelector('details')).toBeNull();
    const stageToggle = within(reportCard).getByRole('button', { name: /托管执行完成/ });
    expect(stageToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(stageToggle);
    expect(stageToggle.getAttribute('aria-expanded')).toBe('true');

    // Typing and sending any normal message below naturally acknowledges the report and continues
    fireEvent.change(composer, { target: { value: '顺便把 changelog 也更新一下' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(ledger.acknowledge).toHaveBeenCalledWith('task-1'));
    expect(c.sendPrompt).toHaveBeenCalledWith('顺便把 changelog 也更新一下', []);
    expect(screen.queryByText('托管完成汇报')).toBeNull();
  });

  it('applies per-Bot custody retry ceiling preference only when customized', async () => {
    expect(readBotCustodyRetryPreset('engineer')).toBe('default');
    expect(resolveBotCustodyMaxRetries('engineer')).toBeUndefined();

    writeBotCustodyRetryPreset('engineer', '12');
    expect(readBotCustodyRetryPreset('engineer')).toBe('12');
    expect(resolveBotCustodyMaxRetries('engineer')).toBe(12);

    const ledger = createInteractiveLedgerMock();
    Object.assign(window.electronAPI, { botTaskLedger: ledger });
    const c = makeController('engineer', 'engineer', '工程师');
    render(<BotConversationPane language="zh" controller={c} />);

    const composer = screen.getByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '开启托管模式，把全仓类型报错修完' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText('准备进入托管模式');
    fireEvent.click(screen.getByRole('button', { name: '开始托管' }));

    await waitFor(() => expect(ledger.create).toHaveBeenCalledTimes(1));
    expect(ledger.create).toHaveBeenCalledWith(
      expect.objectContaining({
        budget: { maxRetries: 12 },
      })
    );

    writeBotCustodyRetryPreset('engineer', 'default');
    expect(resolveBotCustodyMaxRetries('engineer')).toBeUndefined();
  });

  it('renders right sidebar Task Queue as a compact supervision list without redundant report details', () => {
    const acknowledgeTask = vi.fn(async () => true);
    const completedTask: BotTaskRecord = {
      id: 'task-sidebar-1',
      botId: 'default',
      sessionId: 'default-session',
      cwd: '/Users/dev/Oria',
      title: '修复鉴权竞态回归测试',
      prompt: '修复鉴权竞态回归测试',
      tier: 'overnight',
      backend: 'oriaCore',
      status: 'completed',
      budget: { maxDurationMs: 12 * 3600_000, maxRetries: 8, checkpointIntervalMs: 300_000 },
      createdAt: Date.now() - 5000,
      startedAt: Date.now() - 4000,
      updatedAt: Date.now(),
      finishedAt: Date.now(),
      retryCount: 0,
      approvals: [],
      tokenUsage: { input: 100, output: 200, total: 300 },
      eventSeq: 2,
      delivery: {
        summary: '这是一段很长的完整交付报告内容，不应在右侧窄边栏重复展开。',
        artifacts: ['/Users/dev/Oria/src/auth/tokenRefresh.ts'],
        tokenUsage: { input: 100, output: 200, total: 300 },
        deliveredAt: Date.now(),
        acknowledgedAt: null,
        oracleCheck: { state: 'checked', checkedAt: Date.now() },
        oracleReceipt: {
          operationId: 'op-1',
          proposalId: null,
          runId: 'run-1',
          digest: null,
          status: 'succeeded',
          summary: '测试通过',
          artifact: '/Users/dev/Oria/src/auth/tokenRefresh.ts',
          verifiedAt: Date.now(),
        },
      },
    };
    const controller: BotTasksController = {
      tasks: [completedTask],
      loading: false,
      error: null,
      recoveryBackupPath: null,
      unacknowledgedCount: 1,
      pendingApprovalCount: 0,
      refresh: vi.fn(async () => {}),
      createTask: vi.fn(async () => undefined),
      pauseTask: vi.fn(async () => true),
      resumeTask: vi.fn(async () => true),
      steerTask: vi.fn(async () => ({ ok: true, deliveredLive: true })),
      cancelTask: vi.fn(async () => true),
      resolveApproval: vi.fn(async () => true),
      acknowledgeTask,
      loadEvents: vi.fn(async () => []),
    };

    render(<BotTaskQueuePanel compactSidebar compactApprovals controller={controller} />);

    expect(screen.getByText('修复鉴权竞态回归测试')).toBeTruthy();
    expect(screen.getByText('已核对 · 1 个产物')).toBeTruthy();
    expect(screen.queryByText(/这是一段很长的完整交付报告内容/)).toBeNull();
    expect(screen.queryByText(/tokenRefresh\.ts/)).toBeNull();
    expect(screen.queryByText('技术详情')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '标为已收到' }));
    expect(acknowledgeTask).toHaveBeenCalledWith('task-sidebar-1');
  });

  it('allows Chief Oria to delegate custody to a specialist Bot so Oria stays free for chat', async () => {
    const ledger = createInteractiveLedgerMock();
    Object.assign(window.electronAPI, { botTaskLedger: ledger });

    const chief = {
      id: 'default',
      profile: null,
      displayName: 'Oria',
      subtitle: '',
      updatedAt: null,
      running: false,
      kind: 'direct' as const,
      linkedSessionCount: 1,
      linkedRoutineCount: 0,
    };
    const engineer = {
      id: 'engineer',
      profile: 'engineer',
      displayName: '工程师',
      subtitle: '',
      updatedAt: null,
      running: false,
      kind: 'direct' as const,
      linkedSessionCount: 1,
      linkedRoutineCount: 0,
    };
    const c = makeController('default', null, 'Oria', [chief, engineer]);
    c.resolveSessionIdForBot = vi.fn((card) =>
      card.id === 'engineer' ? 'engineer-existing-session' : undefined
    );
    render(<BotConversationPane language="zh" controller={c} />);

    const composer = screen.getByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '开启托管模式，把构建脚本整理干净' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await screen.findByText('准备进入托管模式');
    const assigneeSelect = screen.getByRole('combobox', { name: '执行伙伴' });
    fireEvent.change(assigneeSelect, { target: { value: 'engineer' } });
    fireEvent.click(screen.getByRole('button', { name: '转派给 工程师 托管' }));

    await waitFor(() => expect(ledger.create).toHaveBeenCalledTimes(1));
    expect(ledger.create).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: 'engineer',
        sessionId: 'engineer-existing-session',
        metadata: expect.objectContaining({
          profileId: 'engineer',
          delegatedFromBotId: 'default',
          custodyMode: true,
        }),
      })
    );
    expect(await screen.findByText(/已转派给 工程师 托管/)).toBeTruthy();
    // Oria remains completely unlocked and free to chat!
    expect(screen.queryByText('托管中')).toBeNull();
  });

  it('formats duration and tier labels cleanly in English with zero CJK leakage', () => {
    expect(formatDuration(1000, 'en')).toBe('1s');
    expect(formatDuration(125_000, 'en')).toBe('2m 5s');
    expect(formatDuration(7_380_000, 'en')).toBe('2h 3m');
    expect(formatDuration(1000, 'zh')).toBe('1秒');
    expect(formatTierLabel('overnight', 'en')).toBe('Overnight');
    expect(formatTierLabel('long-running', 'en')).toBe('Long-running');

    const enTask: BotTaskRecord = {
      id: 'task-en-1',
      botId: 'default',
      sessionId: 'default-session',
      cwd: '/Users/dev/Oria',
      title: 'Refactor auth module',
      prompt: 'Refactor auth module',
      tier: 'overnight',
      backend: 'oriaCore',
      status: 'completed',
      budget: { maxDurationMs: 12 * 3600_000, maxRetries: 8, checkpointIntervalMs: 300_000 },
      createdAt: Date.now() - 125_000,
      startedAt: Date.now() - 125_000,
      updatedAt: Date.now(),
      finishedAt: Date.now(),
      retryCount: 0,
      checkpoint: {
        phase: 2,
        summary: 'All unit tests verified',
        attemptedPaths: [],
        updatedAt: Date.now(),
      },
      approvals: [],
      tokenUsage: { input: 10, output: 20, total: 30 },
      eventSeq: 2,
      delivery: {
        summary: 'Done',
        artifacts: [],
        pendingApprovals: [],
        durationMs: 125_000,
        tokenUsage: { input: 10, output: 20, total: 30 },
        deliveredAt: Date.now(),
        acknowledgedAt: null,
      },
    };
    const { container } = render(<BotCustodyProgressCard task={enTask} language="en" />);
    expect(container.textContent).toContain('2m 5s');
    expect(/[\u4e00-\u9fff]/.test(container.textContent ?? '')).toBe(false);
  });

  it('opens Custody Launch Card instead of bypassing custody when a queued custody prompt drains', async () => {
    const ledger = createInteractiveLedgerMock();
    Object.assign(window.electronAPI, { botTaskLedger: ledger });

    const base = makeController('default', null, 'Oria');
    const runningCtrl: BotShellController = { ...base, running: true };
    const view = render(<BotConversationPane language="zh" controller={runningCtrl} />);

    // Queue a custody-intent prompt while the previous chat turn is still responding
    const composer = screen.getByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '我睡觉去了，你帮我把接口测试全部修完' } });
    fireEvent.submit(composer.closest('form')!);
    expect(base.sendPrompt).not.toHaveBeenCalled();

    // Previous chat turn finishes -> queued message drains into Custody Launch Card!
    view.rerender(<BotConversationPane language="zh" controller={{ ...base, running: false }} />);
    await screen.findByText('准备进入托管模式');
    expect(base.sendPrompt).not.toHaveBeenCalled();
    expect(ledger.create).not.toHaveBeenCalled();
  });

  it('suppresses duplicate inline custody approvals when the composer approval dock is already active', () => {
    const ledger = createInteractiveLedgerMock();
    const taskWithApproval: BotTaskRecord = {
      id: 'task-dup-1',
      botId: 'default',
      sessionId: 'default-session',
      cwd: '/Users/dev/Oria',
      title: 'Run tests',
      prompt: 'Run tests',
      tier: 'overnight',
      backend: 'oriaCore',
      status: 'awaiting_approval',
      budget: { maxDurationMs: 12 * 3600_000, maxRetries: 8, checkpointIntervalMs: 300_000 },
      createdAt: Date.now() - 2000,
      startedAt: Date.now() - 2000,
      updatedAt: Date.now(),
      retryCount: 0,
      approvals: [
        {
          id: 'appr-1',
          summary: 'Execute npm test',
          operation: 'npm test',
          requestedAt: Date.now(),
        },
      ],
      tokenUsage: { input: 0, output: 0, total: 0 },
      eventSeq: 1,
    };
    const controller: BotTasksController = {
      tasks: [taskWithApproval],
      loading: false,
      error: null,
      recoveryBackupPath: null,
      unacknowledgedCount: 0,
      pendingApprovalCount: 1,
      refresh: vi.fn(async () => {}),
      createTask: vi.fn(async () => undefined),
      pauseTask: vi.fn(async () => true),
      resumeTask: vi.fn(async () => true),
      steerTask: vi.fn(async () => ({ ok: true, deliveredLive: true })),
      cancelTask: vi.fn(async () => true),
      resolveApproval: vi.fn(async () => true),
      acknowledgeTask: vi.fn(async () => true),
      loadEvents: vi.fn(async () => []),
    };
    expect(ledger).toBeTruthy();
    const view = render(
      <BotCustodyProgressCard
        task={taskWithApproval}
        language="en"
        taskLedger={controller}
        suppressPendingApprovals
      />
    );
    expect(view.queryByText('Execute npm test')).toBeNull();
    view.rerender(
      <BotCustodyProgressCard
        task={taskWithApproval}
        language="en"
        taskLedger={controller}
        suppressPendingApprovals={false}
      />
    );
    expect(view.getByText('Execute npm test')).toBeTruthy();
  });
});
