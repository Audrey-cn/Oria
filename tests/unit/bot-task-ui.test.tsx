import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { botTaskAttentionCount, useBotTasks } from '../../src/modules/bot-shell/hooks/useBotTasks';
import { BotTaskDeliveryCard } from '../../src/modules/bot-shell/components/BotTaskDeliveryCard';
import { BotTaskInboxDrawer } from '../../src/modules/bot-shell/components/BotTaskInboxDrawer';

function task(over: Partial<BotTaskRecord> = {}): BotTaskRecord {
  return {
    id: 't1',
    botId: 'b1',
    title: '夜间重构',
    prompt: 'refactor',
    tier: 'overnight',
    backend: 'codex-cli',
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

const delivered = (over: Partial<BotTaskRecord> = {}) =>
  task({
    id: 'd1',
    status: 'completed',
    delivery: {
      summary: '重构完成',
      artifacts: ['src/a.ts'],
      diffStats: { additions: 10, deletions: 3, branch: 'feat/x' },
      pendingApprovals: [],
      durationMs: 65000,
      tokenUsage: { input: 1, output: 2, total: 3 },
      deliveredAt: 5,
      acknowledgedAt: null,
    },
    ...over,
  });

let api: Record<string, ReturnType<typeof vi.fn>>;
let emit: (change: { task: BotTaskRecord }) => void;
const unsubscribe = vi.fn();

beforeEach(() => {
  unsubscribe.mockClear();
  api = {
    list: vi.fn().mockResolvedValue([task({ updatedAt: 1 }), delivered({ updatedAt: 9 })]),
    onChanged: vi.fn((cb) => {
      emit = cb;
      return unsubscribe;
    }),
    cancel: vi.fn().mockResolvedValue(task()),
    pause: vi.fn().mockResolvedValue(task()),
    resume: vi.fn().mockResolvedValue(task()),
    resolveApproval: vi.fn().mockResolvedValue(task()),
    acknowledge: vi.fn().mockResolvedValue(task()),
    create: vi.fn().mockResolvedValue(task()),
    events: vi
      .fn()
      .mockResolvedValue([{ seq: 1, taskId: 't', type: 'task.created', at: 1, status: 'queued' }]),
  };
  (window as unknown as { electronAPI?: unknown }).electronAPI = { botTaskLedger: api };
});
afterEach(() => {
  cleanup();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('useBotTasks', () => {
  it('clears the inbox from the acknowledgement receipt even if the notification is lost', async () => {
    const initial = delivered({ eventSeq: 2 });
    api.list.mockResolvedValue([initial]);
    api.acknowledge.mockResolvedValue({
      ...initial,
      eventSeq: 3,
      delivery: { ...initial.delivery, acknowledgedAt: 9 },
    });
    const { result } = renderHook(() => useBotTasks());
    await waitFor(() => expect(result.current.unacknowledgedCount).toBe(1));
    await act(async () => {
      await result.current.acknowledgeTask('d1');
    });
    expect(result.current.unacknowledgedCount).toBe(0);
    act(() => emit({ task: initial }));
    expect(result.current.unacknowledgedCount).toBe(0);
  });

  it('uses task action receipts without a broadcast and ignores another task’s receipt', async () => {
    api.list.mockResolvedValue([task()]);
    api.pause.mockResolvedValue(task({ eventSeq: 1, status: 'paused' }));
    api.resume.mockResolvedValue(task({ eventSeq: 2, status: 'running' }));
    api.cancel
      .mockResolvedValueOnce(task({ id: 'other', status: 'cancelled' }))
      .mockResolvedValue(task({ eventSeq: 3, status: 'cancelled' }));
    const { result } = renderHook(() => useBotTasks());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.pauseTask('t1');
    });
    expect(result.current.tasks[0].status).toBe('paused');
    await act(async () => {
      await result.current.resumeTask('t1');
    });
    expect(result.current.tasks[0].status).toBe('running');
    await act(async () => {
      expect(await result.current.cancelTask('t1')).toBe(false);
    });
    expect(result.current.tasks.map((entry) => entry.id)).toEqual(['t1']);
    await act(async () => {
      expect(await result.current.cancelTask('t1')).toBe(true);
    });
    expect(result.current.tasks[0].status).toBe('cancelled');
  });

  it('keeps a newer delivered event when the initial list response arrives late', async () => {
    let completeList!: (tasks: BotTaskRecord[]) => void;
    api.list.mockReturnValue(
      new Promise<BotTaskRecord[]>((resolve) => {
        completeList = resolve;
      })
    );
    const { result } = renderHook(() => useBotTasks());
    act(() => emit({ task: delivered({ id: 't1', eventSeq: 4, updatedAt: 20 }) }));
    await act(async () => {
      completeList([task({ eventSeq: 1 })]);
    });
    expect(result.current.tasks[0].status).toBe('completed');
    expect(result.current.unacknowledgedCount).toBe(1);
  });

  it('projects a reused durable create receipt without requiring a new changed event', async () => {
    api.list.mockResolvedValue([]);
    api.create.mockResolvedValue(delivered({ eventSeq: 4 }));
    const { result } = renderHook(() => useBotTasks());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.createTask({ botId: 'b1', backend: 'oriaCore', prompt: 'work' });
    });
    expect(result.current.tasks.map((entry) => entry.id)).toEqual(['d1']);
    expect(result.current.unacknowledgedCount).toBe(1);
  });

  it('does not regress a live delivery when create returns an older running receipt', async () => {
    api.list.mockResolvedValue([]);
    api.create.mockImplementation(async () => {
      emit({ task: delivered({ id: 't1', eventSeq: 4, updatedAt: 20 }) });
      return task({ eventSeq: 1 });
    });
    const { result } = renderHook(() => useBotTasks());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.createTask({ botId: 'b1', backend: 'oriaCore', prompt: 'work' });
    });
    expect(result.current.tasks[0].status).toBe('completed');
    expect(result.current.unacknowledgedCount).toBe(1);
  });

  it('loads, sorts, reacts to changes and never cancels on unmount', async () => {
    const { result, unmount } = renderHook(() => useBotTasks());
    await waitFor(() => expect(result.current.tasks).toHaveLength(2));
    expect(result.current.tasks[0].id).toBe('d1');
    expect(result.current.inboxTasks).toHaveLength(1);
    expect(result.current.unacknowledgedCount).toBe(1);
    act(() =>
      emit({
        task: task({
          id: 't2',
          status: 'awaiting_approval',
          updatedAt: 20,
          approvals: [{ id: 'a', kind: 'command', summary: 'rm', risk: 'high', requestedAt: 1 }],
        }),
      })
    );
    expect(result.current.pendingApprovalTasks).toHaveLength(1);
    expect(result.current.activeTasks.map((t) => t.id)).toContain('t2');
    expect(result.current.unacknowledgedCount).toBe(2);
    unmount();
    expect(unsubscribe).toHaveBeenCalled();
    expect(api.cancel).not.toHaveBeenCalled();
    expect(api.pause).not.toHaveBeenCalled();
  });

  it('degrades to an empty list without the API', async () => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    const { result } = renderHook(() => useBotTasks());
    expect(result.current.tasks).toEqual([]);
    expect(result.current.loading).toBe(false);
    await expect(result.current.loadEvents('x')).resolves.toEqual([]);
  });
});

describe('verification labels', () => {
  it('use plain check wording where nothing can be checked', async () => {
    const { botTaskVerification } =
      await import('../../src/modules/bot-shell/model/botTaskOutcome');
    const t = delivered({ tier: 'short' });
    t.delivery!.oracleCheck = { state: 'not_applicable', attempts: 0 };
    expect(botTaskVerification(t, 'zh')).toMatchObject({
      state: 'not_applicable',
      label: '无需核对',
    });
    expect(botTaskVerification(t, 'en')).toMatchObject({ label: 'No check needed' });
  });
});

describe('BotTaskDeliveryCard', () => {
  it('renders the briefing and acknowledges', () => {
    const onAck = vi.fn();
    render(<BotTaskDeliveryCard task={delivered()} onAcknowledge={onAck} />);
    expect(screen.getByText('重构完成')).toBeTruthy();
    expect(screen.getByText('src/a.ts')).toBeTruthy();
    expect(screen.getByText(/\+10 \/ -3 · feat\/x/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '标为已收到' }));
    expect(onAck).toHaveBeenCalledWith('d1');
  });

  it('labels the receipt action plainly and states it is not an acceptance', () => {
    const onAck = vi.fn();
    const { rerender } = render(<BotTaskDeliveryCard task={delivered()} onAcknowledge={onAck} />);
    const button = screen.getByRole('button', { name: '标为已收到' });
    expect(button.getAttribute('title')).toBe('只更新收件状态，不代表验收通过');
    expect(button.closest('.bot-task-actions')).toBeTruthy();
    fireEvent.click(button);
    expect(onAck).toHaveBeenCalledWith('d1');
    rerender(<BotTaskDeliveryCard task={delivered()} language="en" onAcknowledge={onAck} />);
    expect(screen.getByRole('button', { name: 'Mark as received' })).toBeTruthy();
    expect(
      screen.getByText(/Only updates inbox status; it doesn't mean the result was accepted\./)
    ).toBeTruthy();
  });

  it('keeps technical details collapsed and moves backend/duration/usage inside', () => {
    render(<BotTaskDeliveryCard task={delivered()} onAcknowledge={vi.fn()} />);
    const details = screen.getByText('技术详情').closest('details');
    expect(details?.open).toBe(false);
    expect(screen.getByText(/OpenAI CLI/).closest('details')).toBe(details);
    expect(details?.textContent).toContain('耗时 1分5秒');
    expect(details?.textContent).toContain('Token 3');
    expect(details?.textContent).toContain('OpenAI CLI');
    fireEvent.click(screen.getByText('技术详情'));
    expect(details?.open).toBe(true);
  });

  it('exposes the original conversation entry without changing the title jump', () => {
    const onJump = vi.fn();
    render(<BotTaskDeliveryCard task={delivered()} onAcknowledge={vi.fn()} onJump={onJump} />);
    const title = screen.getByRole('button', { name: '夜间重构' });
    expect(title.classList.contains('bot-task-jump')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '查看原对话' }));
    expect(onJump).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'succeeded',
      'op',
      '已核对',
      '已与运行记录核对一致。',
      'Checked',
      'It matches the recorded run.',
    ],
    [
      'failed',
      'op',
      '核对未通过',
      '与运行记录不符，请查看下方细节。',
      'Check failed',
      'It does not match the recorded run; see the details below.',
    ],
    ['running', 'op', '等待核对', '核对仍在进行。', 'Check pending', 'The check is still running.'],
    [
      'conflict',
      'op',
      '核对未通过',
      '与运行记录不符，请查看下方细节。',
      'Check failed',
      'It does not match the recorded run; see the details below.',
    ],
    [
      'cancelled',
      'op',
      '未核对',
      '这次结果没有可供核对的记录。',
      'Not checked',
      'This result has no record to check against.',
    ],
    [
      'succeeded',
      'different-op',
      '暂未核对',
      '这次没有拿到可核对的记录，结果尚未核对。',
      'Not checked yet',
      'No checkable record was available, so the result has not been checked.',
    ],
    [
      undefined,
      'op',
      '暂未核对',
      '这次没有拿到可核对的记录，结果尚未核对。',
      'Not checked yet',
      'No checkable record was available, so the result has not been checked.',
    ],
  ] as const)(
    'separates execution, Host status %s for %s, and acknowledgement',
    (status, operationId, zh, plainZh, en, plainEn) => {
      const t = delivered({ metadata: { rpeOperationId: 'op' } });
      const delivery = t.delivery!;
      if (status) {
        if (operationId === 'op')
          delivery.oracleCheck = {
            attempts: 1,
            state: status === 'running' ? 'pending' : 'checked',
          };
        delivery.oracleReceipt = {
          status,
          operationId,
          verifiedAt: 9,
          proposalId: null,
          runId: 'run',
          artifact: { published: true },
          digest: null,
        };
      }
      const { rerender } = render(<BotTaskDeliveryCard task={t} onAcknowledge={vi.fn()} />);
      expect(screen.getByText('执行完成')).toBeTruthy();
      // The verification badge and its explanation are one pair, not a stale label plus a new one.
      expect(within(screen.getByText(zh).closest('p')!).getByText(plainZh)).toBeTruthy();
      expect(screen.getByRole('button', { name: '标为已收到' })).toBeTruthy();
      expect(screen.queryByText(/验真/)).toBeNull();
      expect(screen.queryByText(/签收结果/)).toBeNull();
      delivery.acknowledgedAt = 10;
      rerender(<BotTaskDeliveryCard task={t} language="en" onAcknowledge={vi.fn()} />);
      expect(screen.getByText('Execution complete')).toBeTruthy();
      expect(within(screen.getByText(en).closest('p')!).getByText(plainEn)).toBeTruthy();
      expect(screen.getByText('Received')).toBeTruthy();
      expect(screen.queryByText('Acknowledged')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Mark as received' })).toBeNull();
      expect(
        screen.getByText(/Only updates inbox status; it doesn't mean the result was accepted\./)
      ).toBeTruthy();
      if (en !== 'Checked') expect(screen.queryByText('Checked')).toBeNull();
    }
  );

  it('says plainly that a receipt acknowledgement is not verification', () => {
    const t = delivered({ tier: 'short' });
    t.delivery!.oracleCheck = { state: 'not_applicable', attempts: 0 };
    render(<BotTaskDeliveryCard task={t} onAcknowledge={vi.fn()} />);
    const badge = screen.getByText('无需核对');
    expect(within(badge.closest('p')!).getByText('这类结果没有可自动核对的内容。')).toBeTruthy();
    expect(screen.getByLabelText('只更新收件状态，不代表验收通过。').textContent).toContain(
      '只更新收件状态，不代表验收通过。'
    );
    expect(screen.queryByText('已核对')).toBeNull();
    expect(screen.queryByText(/验真/)).toBeNull();
  });

  it('keeps an ordinary signed delivery unverified without a receipt', () => {
    const t = delivered({ tier: 'short' });
    t.delivery!.acknowledgedAt = 7;
    render(<BotTaskDeliveryCard task={t} onAcknowledge={vi.fn()} />);
    expect(screen.getByText('未核对')).toBeTruthy();
    expect(screen.queryByText('已核对')).toBeNull();
    expect(screen.getByText('已收到')).toBeTruthy();
    const note = screen.getByLabelText('只更新收件状态，不代表验收通过。');
    expect(note.textContent).toContain('只更新收件状态，不代表验收通过。');
  });

  it('shows acknowledged badge', () => {
    const t = delivered();
    t.delivery!.acknowledgedAt = 7;
    render(<BotTaskDeliveryCard task={t} onAcknowledge={vi.fn()} />);
    const badge = screen.getByText('已收到');
    expect(badge.getAttribute('data-received')).toBe('true');
    expect(badge.getAttribute('title')).toBe('只更新收件状态，不代表验收通过');
    expect(screen.queryByText('已签收')).toBeNull();
    expect(screen.queryByRole('button', { name: '标为已收到' })).toBeNull();
  });
});

describe('task attention badge', () => {
  it('deduplicates overlapping running, approval and delivery states and hides settled work', () => {
    const pending = task({
      approvals: [{ id: 'a', kind: 'command', summary: 'Approve', risk: 'normal', requestedAt: 1 }],
    });
    expect(
      botTaskAttentionCount([
        pending,
        pending,
        delivered(),
        delivered({ id: 'signed', delivery: { ...delivered().delivery!, acknowledgedAt: 0 } }),
        task({ id: 'done', status: 'completed' }),
      ])
    ).toBe(2);
  });
});

describe('BotTaskInboxDrawer', () => {
  it('reserves the task counts and waits for the first ledger response before announcing an empty queue', () => {
    const drawer = (loading: boolean) => (
      <BotTaskInboxDrawer
        controller={{ tasks: [], loading, error: null } as unknown as BotTasksController}
        language="en"
        onClose={vi.fn()}
      />
    );
    const view = render(drawer(true));
    expect(screen.queryByText('No tasks')).toBeNull();
    expect(screen.getByRole('tab', { name: 'All' })).toBeTruthy();
    view.rerender(drawer(false));
    expect(screen.getByText('No tasks')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /All\s*0/ })).toBeTruthy();
  });

  it('shows the original backup path alongside the tasks recovered from disk', async () => {
    api.overview = vi.fn().mockResolvedValue({
      tasks: [delivered()],
      recoveryBackupPath: '/ledger/tasks.json.corrupt-backup',
    });
    const view = renderHook(() => useBotTasks());
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    render(<BotTaskInboxDrawer controller={view.result.current} language="zh" onClose={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toContain('已恢复可读取的任务');
    const backup = screen.getByText('备份位置');
    expect(backup.closest('details')?.open).toBe(false);
    fireEvent.click(backup);
    expect(backup.closest('details')?.open).toBe(true);
    expect(
      screen.getByText('/ledger/tasks.json.corrupt-backup').hasAttribute('data-sensitive')
    ).toBe(true);
    expect(screen.getByText('重构完成')).toBeTruthy();
  });

  it('uses the shared quiet drawer and hidden-scrollbar container', () => {
    const onClose = vi.fn();
    render(
      <BotTaskInboxDrawer
        controller={{ tasks: [], error: null } as unknown as BotTasksController}
        language="en"
        onClose={onClose}
      />
    );
    const drawer = screen.getByRole('complementary', { name: 'Task inbox' });
    expect(drawer.classList.contains('bot-drawer')).toBe(true);
    expect(drawer.querySelector('.bot-drawer-scroll')).toBeTruthy();
    const close = within(drawer).getByRole('button', { name: 'Close task inbox' });
    expect(close.classList.contains('bot-drawer-close')).toBe(true);
    expect(close.querySelector('.lucide-panel-right-close')).toBeTruthy();
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });

  async function setup() {
    const view = renderHook(() => useBotTasks());
    await waitFor(() => expect(view.result.current.tasks.length).toBeGreaterThan(0));
    const ui = () => <BotTaskInboxDrawer controller={view.result.current} onClose={vi.fn()} />;
    return { view, ui };
  }

  it('filters tabs and handles separate approval decisions / pause / resume / cancel', async () => {
    const { ui } = await setup();
    act(() =>
      emit({
        task: task({
          id: 'ap',
          status: 'awaiting_approval',
          title: '审批任务',
          updatedAt: 30,
          approvals: [
            { id: 'a1', kind: 'command', summary: '执行脚本', risk: 'normal', requestedAt: 1 },
            { id: 'a2', kind: 'command', summary: '发布版本', risk: 'high', requestedAt: 2 },
          ],
        }),
      })
    );
    act(() =>
      emit({ task: task({ id: 'ps', status: 'paused', title: '暂停任务', updatedAt: 31 }) })
    );
    const { rerender } = render(ui());
    fireEvent.click(screen.getByRole('tab', { name: /待审批/ }));
    expect(screen.getByText('执行脚本')).toBeTruthy();
    // The card binds every decision to its own taskId+approvalId; a second
    // approval is a separate request and must not reuse the previous click.
    await act(async () =>
      // Each button carries its source suffix, so match the exact prefix.
      fireEvent.click(screen.getAllByRole('button', { name: /^批准这一步 · / })[0])
    );
    expect(api.resolveApproval).toHaveBeenCalledWith('ap', 'a1', 'approved', undefined);
    await act(async () =>
      fireEvent.click(screen.getAllByRole('button', { name: /^拒绝并暂停任务 · / }).at(-1)!)
    );
    expect(api.resolveApproval).toHaveBeenCalledWith('ap', 'a2', 'rejected', {
      onReject: 'pause',
    });

    fireEvent.click(screen.getByRole('tab', { name: /待回收/ }));
    expect(screen.getByText('重构完成')).toBeTruthy();
    expect(screen.queryByText('审批任务')).toBeNull();
    expect(screen.getByText('执行完成')).toBeTruthy();
    expect(screen.getByText('暂未核对')).toBeTruthy();
    expect(
      within(screen.getByText('暂未核对').closest('p')!).getByText(
        '这次没有拿到可核对的记录，结果尚未核对。'
      )
    ).toBeTruthy();
    expect(screen.queryByText(/无法核验|验真/)).toBeNull();
    expect(screen.queryByText('OpenAI CLI')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /运行中/ }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '暂停' })));
    expect(api.pause).toHaveBeenCalledWith('t1', undefined);

    fireEvent.click(screen.getByRole('tab', { name: /全部/ }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '恢复' })));
    expect(api.resume).toHaveBeenCalledWith('ps');
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: '取消' })[0]));
    expect(api.cancel).toHaveBeenCalled();
    rerender(ui());
  });

  it('collects deliveries and timelines without exposing a manual task creation form', async () => {
    const { ui } = await setup();
    render(ui());
    expect(
      screen.queryByRole('button', { name: /新建长线|过夜任务|New long-running/i })
    ).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /待回收/ }));
    fireEvent.click(screen.getByRole('button', { name: '查看轨迹' }));
    await waitFor(() => expect(screen.getByText('任务创建')).toBeTruthy());
    expect(api.events).toHaveBeenCalledWith('d1');
    expect(api.create).not.toHaveBeenCalled();
  });
});

describe('selectStripTasks', () => {
  it('keeps this Bot’s live, approval and unsigned tasks only', async () => {
    const { selectStripTasks } =
      await import('../../src/modules/bot-shell/components/BotConversationTaskStrip');
    const picked = selectStripTasks(
      [
        task({ id: 'live' }),
        task({ id: 'other', botId: 'b2' }),
        task({ id: 'done', status: 'completed' }),
        delivered(),
      ],
      ['b1']
    );
    expect(picked.map((t) => t.id).sort()).toEqual(['d1', 'live']);
  });
});
