import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BotConversationTaskStrip,
  crossGroupSourceLabel,
  selectCrossGroupApprovalTasks,
  selectStripTasks,
} from '../../src/modules/bot-shell/components/BotConversationTaskStrip';
import { selectBotActivityTasks } from '../../src/modules/bot-shell/model/botActivityFeed';
import { botTaskMotionSignals } from '../../src/modules/bot-shell/model/botMotion';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';
import type { BotTaskApproval, BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';

function task(over: Partial<BotTaskRecord> = {}): BotTaskRecord {
  return {
    id: 't1',
    botId: 'alpha',
    title: 'Alpha background task',
    prompt: 'Keep working',
    tier: 'long-running',
    backend: 'oriaCore',
    status: 'running',
    budget: { maxDurationMs: 60000, maxRetries: 1, checkpointIntervalMs: 10000 },
    createdAt: 1,
    updatedAt: 1,
    retryCount: 0,
    approvals: [],
    tokenUsage: { input: 0, output: 0, total: 0 },
    eventSeq: 0,
    ...over,
  };
}

function approval(id: string, over: Partial<BotTaskApproval> = {}): BotTaskApproval {
  return {
    id,
    kind: 'command',
    summary: 'copy list',
    operation: 'cp -r src /backup',
    risk: 'normal',
    requestedAt: 1,
    ...over,
  };
}

const roomA: Pick<BotCardView, 'sessionId' | 'displayName' | 'kind'> = {
  sessionId: 'room-a',
  displayName: 'A 组',
  kind: 'group',
};
const roomB: Pick<BotCardView, 'sessionId' | 'displayName' | 'kind'> = {
  sessionId: 'room-b',
  displayName: 'B 组',
  kind: 'group',
};

function groupTask(id: string, groupId: string, approvalId: string, title = 'Group copy') {
  return task({
    id,
    botId: 'alpha',
    groupId,
    status: 'awaiting_approval',
    title,
    approvals: [approval(approvalId)],
  });
}

function controller() {
  return {
    resolveApproval: vi.fn(async () => 'resolved' as const),
    acknowledgeTask: vi.fn(async () => {}),
  };
}

type StripProps = Parameters<typeof BotConversationTaskStrip>[0];

function stripProps(over: Partial<StripProps> = {}): StripProps {
  return {
    tasks: over.tasks ?? [],
    controller: over.controller ?? controller(),
    onOpenInbox: over.onOpenInbox,
    crossGroupTasks: over.crossGroupTasks ?? [],
    cards: over.cards ?? [],
    botName: over.botName ?? '小助',
    conversationKey: over.conversationKey,
    language: over.language,
  };
}

afterEach(cleanup);

describe('私聊/跨群任务范围选择器', () => {
  it('群任务不进私聊任务条，跨群待审批按真实房间归属收编', () => {
    const ids = ['alpha'];
    const directBot = { id: 'alpha', profile: null, kind: 'direct' } as unknown as BotCardView;
    const privatePending = task({
      id: 'p1',
      status: 'awaiting_approval',
      approvals: [approval('ap1')],
    });
    const groupPending = groupTask('g1', 'room-a', 'gap1');
    const roomSessionPending = task({
      id: 'g2',
      botId: 'alpha',
      sessionId: 'room-a',
      status: 'awaiting_approval',
      approvals: [approval('gap2')],
    });
    const done = task({ id: 'p2', status: 'completed' });
    const all = [privatePending, groupPending, roomSessionPending, done];
    const cards = [{ ...roomA, id: 'room-a' }] as unknown as BotCardView[];
    // 私聊任务条（与任务条同源的活动筛选）不含任何群任务。
    expect(
      selectStripTasks(selectBotActivityTasks(all, directBot, cards), ids).map((entry) => entry.id)
    ).toEqual(['p1']);
    expect(selectCrossGroupApprovalTasks(all, ids).map((entry) => entry.id)).toEqual(['g1']);
    expect(selectCrossGroupApprovalTasks(all, ids, [roomA]).map((entry) => entry.id)).toEqual([
      'g1',
      'g2',
    ]);
  });
});

describe('跨群「查看请求」原位展开', () => {
  const cross = [groupTask('grp', 'room-a', 'gap')];

  it('带群名展示查看请求，点击在原位独立展开审批卡，不跳私聊抽屉', () => {
    const onOpenInbox = vi.fn();
    render(
      <BotConversationTaskStrip
        {...stripProps({ crossGroupTasks: cross, cards: [roomA], onOpenInbox })}
      />
    );
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('A 组');
    expect(row.textContent).not.toContain('小助');
    const button = within(row).getByRole('button', { name: '查看请求' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    // 不能跳到私聊抽屉，也不能去审批其它单。
    expect(onOpenInbox).not.toHaveBeenCalled();
    const card = document.querySelector('[data-bot-task-approval-card]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.getAttribute('data-task-id')).toBe('grp');
    expect(card.getAttribute('data-approval-id')).toBe('gap');
    // 原群这条请求的具体内容与操作。
    expect(card.textContent).toContain('A 组');
    expect(card.textContent).toContain('copy list');
    expect(card.textContent).toContain('cp -r src /backup');
    expect(card.textContent).toContain('授权 1 次');
    expect(row.className).toContain('bot-task-strip-item--expanded');
    // 再点收起。
    fireEvent.click(button);
    expect(document.querySelector('[data-bot-task-approval-card]')).toBeNull();
  });

  it('收件箱入口仍可用', () => {
    const onOpenInbox = vi.fn();
    render(
      <BotConversationTaskStrip
        {...stripProps({ crossGroupTasks: cross, cards: [roomA], onOpenInbox })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '任务队列与定时任务' }));
    expect(onOpenInbox).toHaveBeenCalledOnce();
  });
});

describe('批准仅作用于眼前 task+approval', () => {
  it('展开谁就批谁，不动其它单，决定后收成单行回执', async () => {
    const c = controller();
    render(
      <BotConversationTaskStrip
        {...stripProps({
          controller: c,
          crossGroupTasks: [
            groupTask('grp-a', 'room-a', 'gap-a', 'Group A copy'),
            groupTask('grp-b', 'room-b', 'gap-b', 'Group B copy'),
          ],
          cards: [roomA, roomB],
        })}
      />
    );
    const rowB = document.querySelector(
      '[data-bot-cross-group-item][data-task-id="grp-b"]'
    ) as HTMLElement;
    fireEvent.click(within(rowB).getByRole('button', { name: '查看请求' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^批准这一步/ }));
    });
    expect(c.resolveApproval).toHaveBeenCalledTimes(1);
    expect(c.resolveApproval).toHaveBeenCalledWith('grp-b', 'gap-b', 'approved');
    const receipt = document.querySelector('[data-bot-approval-receipt]') as HTMLElement;
    expect(receipt.textContent).toContain('已批准');
  });

  it('拒绝同样只作用于这条 task+approval', async () => {
    const c = controller();
    render(
      <BotConversationTaskStrip
        {...stripProps({
          controller: c,
          crossGroupTasks: [groupTask('grp-a', 'room-a', 'gap-a')],
          cards: [roomA],
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '查看请求' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^拒绝并暂停任务/ }));
    });
    expect(c.resolveApproval).toHaveBeenCalledTimes(1);
    expect(c.resolveApproval).toHaveBeenCalledWith('grp-a', 'gap-a', 'rejected', {
      onReject: 'pause',
    });
    expect(document.querySelector('[data-bot-approval-receipt]')?.textContent).toContain('已拒绝');
  });

  it('同名审批不复用卡片状态：卡绑定 task+approval 两者', async () => {
    const c = controller();
    render(
      <BotConversationTaskStrip
        {...stripProps({
          controller: c,
          crossGroupTasks: [groupTask('ta', 'room-a', 'dup'), groupTask('tb', 'room-b', 'dup')],
          cards: [roomA, roomB],
        })}
      />
    );
    const rowA = document.querySelector('[data-task-id="ta"]') as HTMLElement;
    fireEvent.click(within(rowA).getByRole('button', { name: '查看请求' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^批准这一步/ }));
    });
    // 换到另一条同名审批：不能沿用刚才的回执/点击。
    const rowB = document.querySelector('[data-task-id="tb"]') as HTMLElement;
    fireEvent.click(within(rowB).getByRole('button', { name: '查看请求' }));
    expect(screen.queryByText(/已批准/)).toBeNull();
    const approve = screen.getByRole('button', { name: /^批准这一步/ });
    const card = document.querySelector('[data-bot-task-approval-card]') as HTMLElement;
    expect(card.getAttribute('data-task-id')).toBe('tb');
    expect(card.getAttribute('data-approval-id')).toBe('dup');
    await act(async () => {
      fireEvent.click(approve);
    });
    expect(c.resolveApproval).toHaveBeenLastCalledWith('tb', 'dup', 'approved');
    expect(c.resolveApproval).toHaveBeenCalledTimes(2);
  });
});

describe('未知群来源与跨会话清理', () => {
  it('未知群审批显示真实来源，不冒用私聊', () => {
    render(
      <BotConversationTaskStrip
        {...stripProps({
          crossGroupTasks: [groupTask('grp-x', 'room-x', 'gap-x')],
          cards: [],
          botName: '小助',
        })}
      />
    );
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('未知群（room-x）');
    expect(row.textContent).not.toContain('小助');
    fireEvent.click(within(row).getByRole('button', { name: '查看请求' }));
    const card = document.querySelector('[data-bot-task-approval-card]') as HTMLElement;
    expect(card.textContent).toContain('未知群（room-x）');
    expect(card.textContent).not.toContain('小助');
    expect(crossGroupSourceLabel(groupTask('grp-x', 'room-x', 'gap-x'), [], 'en')).toBe(
      'Unknown group (room-x)'
    );
  });

  it('跨会话清理选择：换会话收起原位展开的审批卡', () => {
    const props = stripProps({
      crossGroupTasks: [groupTask('grp', 'room-a', 'gap')],
      cards: [roomA],
      conversationKey: 'session-1',
    });
    const { rerender } = render(<BotConversationTaskStrip {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '查看请求' }));
    expect(document.querySelector('[data-bot-task-approval-card]')).toBeTruthy();
    rerender(<BotConversationTaskStrip {...props} conversationKey="session-2" />);
    expect(document.querySelector('[data-bot-task-approval-card]')).toBeNull();
    expect(screen.getByRole('button', { name: '查看请求' }).getAttribute('aria-expanded')).toBe(
      'false'
    );
  });
});

describe('审批卡不挤在一行', () => {
  it('展开的审批卡在条目中独占整行', () => {
    const css = readFileSync('src/modules/bot-shell/components/bot-task-approval-card.css', 'utf8');
    const { container } = render(<style>{css}</style>);
    const rules = Array.from(container.querySelector('style')!.sheet!.cssRules) as CSSStyleRule[];
    const wrap = rules.find(
      (rule) => rule.selectorText?.replace(/\s+/g, ' ') === '.bot-task-strip-item--expanded'
    );
    expect(wrap).toBeTruthy();
    expect(wrap!.style.flexWrap).toBe('wrap');
    const fullRow = rules.filter((rule) =>
      (rule.selectorText ?? '')
        .replace(/\s+/g, ' ')
        .includes('.bot-task-strip-item--expanded > .bot-task-approval-card')
    );
    expect(fullRow.length).toBeGreaterThan(0);
    expect(fullRow[0].style.width).toBe('100%');
  });
});

describe('私聊任务状态动效只统计私聊', () => {
  it('群任务与群审批不驱动私聊动效', () => {
    const cards = [
      { id: 'room-a', sessionId: 'room-a', displayName: 'A 组', kind: 'group' },
    ] as unknown as BotCardView[];
    const directBot = { id: 'alpha', profile: null, kind: 'direct' } as unknown as BotCardView;
    const tasks = [task({ id: 'priv', status: 'running' }), groupTask('grp', 'room-a', 'gap')];
    const scoped = selectBotActivityTasks(tasks, directBot, cards);
    expect(scoped.map((entry) => entry.id)).toEqual(['priv']);
    const signals = botTaskMotionSignals(scoped, ['alpha']);
    expect(signals.executing).toBe(true);
    expect(signals.awaitingApproval).toBe(false);
    // 未按会话范围筛选时，群审批会误驱动私聊动效。
    expect(botTaskMotionSignals(tasks, ['alpha']).awaitingApproval).toBe(true);
  });
});
