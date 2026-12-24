import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { RpeProposalReview } from '../../electron/shared/rpe-workflow';
import type { RsiProposal } from '../../electron/shared/rsi';
import { useRpeProposalReviews } from '../../src/modules/oria-shell/components/RpeProposalReviews';
import { RsiEvolutionPanel } from '../../src/widgets/memory-starmap/RsiEvolutionPanel';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  {
    zh: true,
    recipe: { style: 'pretty' as const },
    subject: 'JSON 格式化 · 仅限原项目',
    suggestion: '结构相同时建议缩进换行，方便阅读',
  },
  {
    zh: false,
    recipe: { style: 'minify' as const },
    subject: 'JSON formatting · Original workspace only',
    suggestion: 'Suggest compact, single-line output for matching JSON structures',
  },
  {
    zh: true,
    recipe: { keys: ['sku', 'region'], keep: 'first' as const },
    subject: 'CSV 去重 · 仅限原项目',
    suggestion: '同表头时建议按 sku + region 去重，保留首条',
  },
])(
  'reviews $recipe as a scoped suggestion without approving a run',
  async ({ zh, recipe, subject, suggestion }) => {
    const proposal: RsiProposal = {
      id: 'rsi-' + '1'.repeat(32),
      kind: 'workflow-rule',
      status: 'pending',
      verifierGate: 'workflow-review',
      rationale: 'Suggest the verified rule.',
      evidence: {
        series: '1'.repeat(64),
        scope: '2'.repeat(64),
        samples: 3,
        occurrences: 3,
        ...recipe,
      },
    };
    const rsiResolveProposal = vi.fn(async (_id: string, action: string) => {
      proposal.status = action === 'accept' ? 'accepted' : 'pending';
      return { ok: true };
    });
    const confirmTask = vi.fn();
    const executeOperation = vi.fn();
    vi.stubGlobal('electronAPI', {
      rsiListProposals: async () => ({
        proposals: [{ ...proposal }],
        archiveCount: 0,
        archive: [],
      }),
      rsiResolveProposal,
      rpeWorkflow: { confirmTask, executeOperation },
    });
    render(<RsiEvolutionPanel zh={zh} refreshKey={0} />);
    fireEvent.click(
      await screen.findByRole('button', { name: zh ? /演进提案/ : /Evolution proposals/ })
    );
    await screen.findByText(subject);
    expect(screen.getByText(suggestion)).toBeTruthy();
    expect(
      screen.getByText(
        zh
          ? '3 次交付通过验证，执行前仍需确认'
          : '3 verified deliveries · confirmation still required'
      )
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: zh ? '接受' : 'Accept' }));
    fireEvent.click(await screen.findByRole('button', { name: zh ? '回滚' : 'Roll back' }));
    await screen.findByRole('button', { name: zh ? '接受' : 'Accept' });
    expect(rsiResolveProposal.mock.calls).toEqual([
      [proposal.id, 'accept'],
      [proposal.id, 'rollback'],
    ]);
    expect(confirmTask).not.toHaveBeenCalled();
    expect(executeOperation).not.toHaveBeenCalled();
  }
);

function Reviews() {
  return useRpeProposalReviews('session', 'zh');
}

it('keeps failed proposal reads private and retries only the list', async () => {
  const listReviews = vi
    .fn()
    .mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'rpe-workflow:list-reviews': SQLITE_BUSY /private/a.db"
      )
    )
    .mockResolvedValueOnce([]);
  const executeOperation = vi.fn();
  vi.stubGlobal('electronAPI', { rpeWorkflow: { listReviews, executeOperation } });
  render(<Reviews />);
  expect((await screen.findByRole('alert')).textContent).not.toMatch(/SQLITE|private|list-reviews/);
  fireEvent.click(screen.getByRole('button', { name: '重新读取提案' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(listReviews).toHaveBeenCalledTimes(2);
  expect(executeOperation).not.toHaveBeenCalled();
});

const delivered: RpeProposalReview = {
  id: 'review',
  title: 'RPE · json.normalize',
  summary: 'Ready',
  content: 'Formatted JSON',
  status: 'applied',
  state: 'succeeded',
  operationId: 'operation',
  runId: 'run',
  digest: 'digest',
  generation: 1,
  confirmationId: 'confirmation',
  errors: [],
  canWithdrawRule: true,
};

it('can cancel a confirmed workflow without running it after an engine upgrade', async () => {
  const cancelTask = vi.fn(async () => ({ status: 'cancelled' }));
  const executeOperation = vi.fn();
  const listReviews = vi
    .fn()
    .mockResolvedValueOnce([
      {
        ...delivered,
        hostProposalId: 'host-proposal',
        status: 'approved',
        state: 'confirmed',
        generation: 3,
        runId: null,
      },
    ])
    .mockResolvedValue([]);
  vi.stubGlobal('electronAPI', { rpeWorkflow: { listReviews, cancelTask, executeOperation } });
  render(<Reviews />);
  fireEvent.click(await screen.findByRole('button', { name: '取消工作流' }));
  expect(cancelTask).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认撤回' }));
  await waitFor(() =>
    expect(cancelTask).toHaveBeenCalledExactlyOnceWith({
      operationId: 'operation',
      expectedGeneration: 3,
      reviewBinding: {
        sessionId: 'session',
        reviewId: 'review',
        proposalId: 'host-proposal',
        digest: 'digest',
        confirmationId: 'confirmation',
      },
      reason: undefined,
    })
  );
  expect(executeOperation).not.toHaveBeenCalled();
});

it('limits withdrawal to saved rules with a successful run, regardless of the title', async () => {
  const items = [
    { ...delivered, canWithdrawRule: false },
    { ...delivered, title: 'RPE · tabular.deduplicate', canWithdrawRule: undefined },
    { ...delivered, title: 'RPE · unknown', canWithdrawRule: undefined },
    { ...delivered, state: 'unknown' },
    { ...delivered, runId: null },
  ].map((item, i) => ({ ...item, id: String(i) }));
  vi.stubGlobal('electronAPI', {
    rpeWorkflow: { listReviews: async () => items, withdrawRule: vi.fn() },
  });
  render(<Reviews />);
  await screen.findByRole('region', { name: 'RPE 工作流提案' });
  expect(screen.queryByRole('button', { name: '不再沿用这次规则' })).toBeNull();
});

it.each(['RPE · json.normalize', 'RPE · tabular.deduplicate'])(
  'retries withdrawal for %s and keeps the receipt after eligibility refreshes',
  async (title) => {
    const listReviews = vi
      .fn()
      .mockResolvedValueOnce([{ ...delivered, title }])
      .mockResolvedValue([{ ...delivered, title, canWithdrawRule: false }]);
    const withdrawRule = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue(true);
    vi.stubGlobal('electronAPI', { rpeWorkflow: { listReviews, withdrawRule } });
    render(<Reviews />);
    const stop = await screen.findByRole('button', { name: '不再沿用这次规则' });
    fireEvent.click(stop);
    await screen.findByRole('alert');
    fireEvent.click(stop);
    await waitFor(() => expect(listReviews).toHaveBeenCalledTimes(2));
    expect(withdrawRule.mock.calls).toEqual([[delivered.operationId], [delivered.operationId]]);
    expect(screen.getByText('已停止沿用，交付文件不变')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: '不再沿用这次规则' })).toBeNull();
  }
);

it('reports an already inactive rule without hiding a later run’s withdrawal action', async () => {
  const item = { ...delivered, title: '已整理 JSON' };
  const listReviews = vi
    .fn()
    .mockResolvedValueOnce([item])
    .mockResolvedValueOnce([{ ...item, canWithdrawRule: false }])
    .mockResolvedValue([{ ...item, runId: 'next-run' }]);
  const withdrawRule = vi.fn().mockResolvedValue(false);
  const reconcileTask = vi.fn().mockResolvedValue({ status: 'succeeded', runId: 'next-run' });
  vi.stubGlobal('electronAPI', { rpeWorkflow: { listReviews, withdrawRule, reconcileTask } });
  render(<Reviews />);
  fireEvent.click(await screen.findByRole('button', { name: '不再沿用这次规则' }));
  await screen.findByText('这次交付没有生效中的规则');
  await waitFor(() => expect(listReviews).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: '不再沿用这次规则' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '检查回执' }));
  await screen.findByText('next-run');
  expect(screen.getByRole('button', { name: '不再沿用这次规则' })).toBeTruthy();
  expect(screen.queryByText('这次交付没有生效中的规则')).toBeNull();
  expect(withdrawRule).toHaveBeenCalledExactlyOnceWith(item.operationId);
});

it('explains that a changed adapter needs a fresh proposal, without offering to run the old one', async () => {
  const item = {
    ...delivered,
    state: 'stale',
    status: 'rejected',
    runId: null,
    errors: ['capability_catalog_changed'],
  };
  vi.stubGlobal('electronAPI', {
    rpeWorkflow: { listReviews: vi.fn(async () => [item]), executeOperation: vi.fn() },
  });
  render(<Reviews />);
  expect((await screen.findByRole('alert')).textContent).toMatch(/重新提交/);
  expect(screen.queryByRole('button', { name: '运行工作流' })).toBeNull();
});
