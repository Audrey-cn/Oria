import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { BotActivityPopover } from '../../src/modules/bot-shell/components/BotActivityPopover';
import { BotTaskTimeline } from '../../src/modules/bot-shell/components/BotTaskTimeline';

afterEach(cleanup);

const ledgerTask = (overrides: Partial<BotTaskRecord> = {}): BotTaskRecord => ({
  id: 'research',
  botId: 'alpha',
  sessionId: 'session-a',
  title: 'Research task',
  prompt: 'Research the product',
  tier: 'long',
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

const openActivity = () => {
  const trigger = screen.getByRole('button', { name: /^(Activity|活动) ·/ });
  fireEvent.click(trigger);
  return { trigger, dialog: screen.getByRole('dialog') };
};

describe('Wave 15A activity controls', () => {
  it('labels background verification updates in the timeline', () => {
    render(
      <BotTaskTimeline
        events={[
          { type: 'task.oracle_checked', seq: 1, taskId: 'task', at: 1, status: 'completed' },
        ]}
      />
    );
    expect(screen.getByText('验真状态更新')).toBeTruthy();
  });

  it('clears inapplicable overnight results but keeps pending and unavailable checks', () => {
    const states = ['not_applicable', 'pending', 'unavailable'] as const;
    const tasks = states.map((state) =>
      ledgerTask({
        id: state,
        title: state,
        tier: 'overnight',
        status: 'completed',
        delivery: {
          summary: 'Report',
          artifacts: [],
          pendingApprovals: [],
          durationMs: 10,
          tokenUsage: { input: 0, output: 0, total: 0 },
          deliveredAt: 5,
          acknowledgedAt: null,
          oracleCheck: { state, attempts: 1 },
        },
      })
    );
    render(<BotActivityPopover language="en" tasks={tasks} />);
    const { dialog } = openActivity();
    const completed = within(dialog).getByRole('region', { name: 'Completed' });
    expect(within(completed).getByText('not_applicable')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear completed' }));
    expect(within(dialog).queryByText('not_applicable')).toBeNull();
    const attention = within(dialog).getByRole('region', { name: 'Needs attention' });
    expect(within(attention).getByText('pending')).toBeTruthy();
    expect(within(attention).getByText('unavailable')).toBeTruthy();
  });

  it('partitions active work before completed receipts, including paused and approval work', () => {
    render(
      <BotActivityPopover
        language="en"
        delegations={[
          {
            id: 'recovered',
            sessionId: 'session-a',
            status: 'recovered',
            summary: 'Recovered delegation',
          },
          {
            id: 'delegated',
            sessionId: 'session-a',
            status: 'dispatched',
            summary: 'Delegated work',
          },
        ]}
        tasks={[
          ledgerTask({ id: 'finished', title: 'Finished work', status: 'completed' }),
          ledgerTask({ id: 'approval', title: 'Approval work', status: 'awaiting_approval' }),
          ledgerTask({ id: 'paused', title: 'Paused work', status: 'paused' }),
        ]}
      />
    );
    const { dialog, trigger } = openActivity();
    const sections = within(dialog).getAllByRole('region');
    expect(sections.map((section) => section.getAttribute('aria-label'))).toEqual([
      'Active',
      'Completed',
    ]);
    expect(
      within(sections[0])
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      'Delegated workDispatched',
      'Approval workAwaiting approvalResearch the product',
      'Paused workPausedResearch the product',
    ]);
    expect(within(sections[1]).getAllByRole('listitem')).toHaveLength(2);
    expect(trigger.getAttribute('aria-label')).toBe('Activity · 3');
  });

  it('labels sections and the clear control in Chinese', () => {
    render(
      <BotActivityPopover
        language="zh"
        tasks={[
          ledgerTask(),
          ledgerTask({ id: 'done', title: '已结束的任务', status: 'completed' }),
        ]}
      />
    );
    const { dialog } = openActivity();
    expect(within(dialog).getByRole('region', { name: '进行中' })).toBeTruthy();
    expect(within(dialog).getByRole('region', { name: '已完成' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '清除已完成' })).toBeTruthy();
  });

  it('clears only completed entries and reveals dismissed IDs when they reactivate', () => {
    const tasks = [
      ledgerTask({ id: 'finished', title: 'Finished work', status: 'completed' }),
      ledgerTask({ id: 'approval', title: 'Approval work', status: 'awaiting_approval' }),
      ledgerTask({ id: 'paused', title: 'Paused work', status: 'paused' }),
    ];
    const { rerender } = render(<BotActivityPopover language="en" tasks={tasks} />);
    const { dialog } = openActivity();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear completed' }));
    expect(screen.queryByText('Finished work')).toBeNull();
    expect(screen.getByText('Approval work')).toBeTruthy();
    expect(screen.getByText('Paused work')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Completed' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear completed' })).toBeNull();
    rerender(
      <BotActivityPopover
        language="en"
        tasks={[
          ...tasks.slice(1),
          ledgerTask({ id: 'finished', title: 'Reactivated work', status: 'retrying' }),
          ledgerTask({ id: 'new-result', title: 'New result', status: 'failed' }),
        ]}
      />
    );
    expect(screen.getByText('Reactivated work')).toBeTruthy();
    expect(screen.getByText('New result')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear completed' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Needs attention' }).textContent).toContain(
      'New result'
    );
  });

  it('keeps failures and cancellations visible when successful receipts are cleared', () => {
    const { rerender } = render(
      <BotActivityPopover
        language="zh"
        tasks={[
          ledgerTask({ id: 'ok', title: '导出图片', status: 'completed' }),
          ledgerTask({ id: 'error', title: '同步手记', status: 'failed' }),
          ledgerTask({ id: 'cancel', title: '上传文件', status: 'cancelled' }),
        ]}
        delegations={[
          { id: 'd1', sessionId: 'session-a', status: 'failed', summary: '委派失败' },
          { id: 'd2', sessionId: 'session-a', status: 'recovered', summary: '委派完成' },
        ]}
      />
    );
    const { dialog, trigger } = openActivity();
    const attention = within(dialog).getByRole('region', { name: '需处理' });
    const cancelled = within(dialog).getByRole('region', { name: '已取消' });
    fireEvent.click(within(dialog).getByRole('button', { name: '清除已完成' }));
    expect(within(dialog).queryByText('导出图片')).toBeNull();
    expect(within(dialog).queryByText('委派完成')).toBeNull();
    expect(within(attention).getByText('同步手记')).toBeTruthy();
    expect(within(attention).getByText('委派失败')).toBeTruthy();
    expect(within(cancelled).getByText('上传文件')).toBeTruthy();
    expect(trigger.getAttribute('aria-label')).toBe('活动 · 3');
    expect(within(dialog).queryByRole('button', { name: '清除已完成' })).toBeNull();

    // A delayed verification failure must resurface even after dismissal of the same task.
    rerender(
      <BotActivityPopover
        language="en"
        tasks={[
          ledgerTask({
            id: 'ok',
            status: 'completed',
            delivery: {
              summary: 'Exported',
              artifacts: [],
              pendingApprovals: [],
              durationMs: 10,
              tokenUsage: { input: 0, output: 0, total: 0 },
              deliveredAt: 5,
              acknowledgedAt: null,
              oracleReceipt: {
                operationId: 'op',
                status: 'failed',
                verifiedAt: 9,
                proposalId: null,
                runId: null,
                digest: null,
              },
            },
          }),
        ]}
      />
    );
    expect(within(dialog).getByRole('region', { name: 'Needs attention' }).textContent).toContain(
      'Verification failed'
    );
    expect(trigger.getAttribute('aria-label')).toBe('Activity · 1');
  });

  it('keeps an accessible focused panel after clearing the last visible receipt', () => {
    render(<BotActivityPopover language="en" tasks={[ledgerTask({ status: 'completed' })]} />);
    const { trigger, dialog } = openActivity();
    const clear = within(dialog).getByRole('button', { name: 'Clear completed' });
    clear.focus();
    fireEvent.click(clear);
    expect(screen.queryByText('Research task')).toBeNull();
    expect(screen.getByText('No activity')).toBeTruthy();
    expect(document.activeElement).toBe(dialog);
    expect(trigger.getAttribute('aria-label')).toBe('Activity · 0');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens delegation targets without changing their disclosure state', () => {
    const onOpenTarget = vi.fn();
    render(
      <BotActivityPopover
        language="en"
        onOpenTarget={onOpenTarget}
        delegations={[
          {
            id: 'delegated',
            sessionId: 'session-a',
            target: 'Researcher',
            status: 'running',
            summary: 'Research the product',
            items: [
              { id: 'verify', target: 'Verifier', title: 'Verify sources', status: 'running' },
            ],
          },
        ]}
      />
    );
    const { dialog } = openActivity();
    const item = within(dialog).getByRole('listitem');
    const details = item.querySelector('details');
    fireEvent.click(within(item).getByRole('button', { name: 'Open target: Researcher' }));
    expect(onOpenTarget).toHaveBeenCalledWith('Researcher');
    expect(details?.open).toBe(false);
    fireEvent.click(within(item).getByText('Researcher', { selector: '.bot-activity-title' }));
    expect(details?.open).toBe(true);
    fireEvent.click(within(item).getByRole('button', { name: 'Open target: Verifier' }));
    expect(onOpenTarget).toHaveBeenLastCalledWith('Verifier');
    expect(details?.open).toBe(true);
  });

  it('stops eligible ledger tasks only, passing their task IDs', () => {
    const onStopTask = vi.fn();
    const statuses = [
      'dispatched',
      'running',
      'queued',
      'retrying',
      'awaiting_approval',
      'paused',
      'completed',
      'failed',
      'cancelled',
    ] as const;
    render(
      <BotActivityPopover
        language="en"
        onStopTask={onStopTask}
        delegations={[
          {
            id: 'delegated',
            sessionId: 'session-a',
            status: 'running',
            summary: 'Running delegation',
          },
        ]}
        tasks={statuses.map((status) =>
          ledgerTask({
            id: `task-${status}`,
            title: `${status} ledger`,
            status: status as BotTaskRecord['status'],
          })
        )}
      />
    );
    const { dialog } = openActivity();
    const controls = within(dialog).getAllByRole('button', { name: /^Stop task:/ });
    expect(controls).toHaveLength(4);
    controls.forEach((control) => fireEvent.click(control));
    expect(onStopTask.mock.calls).toEqual([
      ['task-dispatched'],
      ['task-running'],
      ['task-queued'],
      ['task-retrying'],
    ]);
    expect(
      within(dialog).queryByRole('button', { name: /Stop task: Running delegation/ })
    ).toBeNull();
  });

  it('omits target and stop actions when their callbacks are absent', () => {
    render(
      <BotActivityPopover
        language="en"
        tasks={[ledgerTask()]}
        delegations={[
          {
            id: 'delegated',
            sessionId: 'session-a',
            target: 'Researcher',
            status: 'running',
            summary: 'Research',
          },
        ]}
      />
    );
    const { dialog } = openActivity();
    expect(within(dialog).queryByRole('button', { name: /^Open target:/ })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /^Stop task:/ })).toBeNull();
  });

  it('retains focus, disclosure, close, and outside pointer behavior with actions present', () => {
    render(<BotActivityPopover language="en" tasks={[ledgerTask()]} onStopTask={vi.fn()} />);
    const { trigger, dialog } = openActivity();
    expect(document.activeElement).toBe(dialog);
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id);
    fireEvent.click(within(dialog).getByText('Research task'));
    expect(dialog.querySelector('details')?.open).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close activity' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
