import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotCollaborationTopologyCard } from '../../src/modules/bot-shell/components/BotCollaborationTopologyCard';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';

afterEach(cleanup);

function makeCard(overrides: Partial<BotCardView> = {}): BotCardView {
  return {
    id: 'chief',
    kind: 'direct',
    profile: 'default',
    displayName: '首席伙伴',
    sessionId: 'sess-1',
    preview: '',
    running: false,
    motionState: 'idle',
    unreadCount: 0,
    ...overrides,
  } as BotCardView;
}

describe('BotCollaborationTopologyCard', () => {
  it('renders nothing when the active session has no delegations', () => {
    const bot = makeCard();
    const controller = {
      activeSessionId: 'sess-1',
      allCards: [bot],
      taskRecoveries: [],
      interactiveState: { pendingApprovals: [], pendingPrompt: null, tasks: [] },
      selectBot: vi.fn(),
      sendPrompt: vi.fn(),
    } as unknown as BotShellController;

    const { container } = render(
      <BotCollaborationTopologyCard language="zh" controller={controller} bot={bot} />
    );
    expect(container.querySelector('[data-bot-collaboration-topology]')).toBeNull();
  });

  it('renders parallel delegation branches with status badges, child jump, and failed-branch retry', () => {
    const chief = makeCard();
    const researcher = makeCard({
      id: 'researcher',
      profile: 'researcher',
      displayName: '调研专员',
      sessionId: 'sess-r',
    });
    const selectBot = vi.fn();
    const sendPrompt = vi.fn().mockResolvedValue(true);
    const controller = {
      activeSessionId: 'sess-1',
      allCards: [chief, researcher],
      taskRecoveries: [
        {
          id: 'batch-1',
          sessionId: 'sess-1',
          status: 'running',
          summary: '并行调研与核验',
          items: [
            {
              id: 'item-1',
              title: '检索竞品定价策略',
              target: 'researcher',
              status: 'recovered',
              result: '已汇总 4 家核心竞品',
            },
            {
              id: 'item-2',
              title: '校验接口安全边界',
              target: 'auditor',
              status: 'failed',
              result: '超时未响应',
            },
          ],
        },
      ],
      interactiveState: { pendingApprovals: [], pendingPrompt: null, tasks: [] },
      selectBot,
      sendPrompt,
    } as unknown as BotShellController;

    const { container } = render(
      <BotCollaborationTopologyCard language="zh" controller={controller} bot={chief} />
    );

    expect(container.querySelector('[data-bot-collaboration-topology]')).toBeTruthy();
    expect(container.querySelectorAll('[data-topology-branch]')).toHaveLength(2);
    expect(screen.getByText('协作拓扑')).toBeVisible();
    expect(screen.getByText('已完成 1/2')).toBeVisible();
    expect(screen.getByText('调研专员')).toBeVisible();
    expect(screen.getByText('已汇总 4 家核心竞品')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '打开子 Bot' }));
    expect(selectBot).toHaveBeenCalledExactlyOnceWith(researcher);

    fireEvent.click(screen.getByRole('button', { name: '重跑分支' }));
    expect(sendPrompt).toHaveBeenCalledWith(expect.stringContaining('校验接口安全边界'));

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    fireEvent.click(screen.getByRole('button', { name: '导出蓝图' }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('schemaVersion: 1'));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('调研专员'));
  });
});
