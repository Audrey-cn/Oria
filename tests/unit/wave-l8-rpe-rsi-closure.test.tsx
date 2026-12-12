import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerProposalLedgerIpc } from '../../electron/modules/proposal-ledger/ipc';
import type { ProposalLedgerService } from '../../electron/modules/proposal-ledger/service';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import type { RpeProposalReview } from '../../electron/shared/rpe-workflow';
import { useRpeProposalReviews } from '../../src/modules/oria-shell/components/RpeProposalReviews';
import { ProposalCard } from '../../src/shared/ui/ProposalCard';
import type { RsiProposal, RsiReviewSnapshot } from '../../src/types/electron-api-features';
import { RsiEvolutionPanel } from '../../src/widgets/memory-starmap/RsiEvolutionPanel';

const proposalIpc = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, input: unknown) => Promise<unknown>>(),
  service: {
    recordProposal: vi.fn(),
    decideProposal: vi.fn(),
    applyProposal: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, input: unknown) => Promise<unknown>) =>
      proposalIpc.handlers.set(channel, handler),
  },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => ({
      type: new Map([
        [1, 'main'],
        [2, 'thread'],
        [3, 'quick'],
      ]).get(id),
    }),
  },
}));
vi.mock('../../electron/modules/proposal-ledger/production', () => ({
  createProductionProposalLedgerService: () => proposalIpc.service,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('authorizes proposal writes from a detached thread and rejects untrusted frames and windows', async () => {
  registerProposalLedgerIpc();
  const mainFrame = {};
  const event = (id: number, senderFrame = mainFrame) => ({
    sender: { id, isDestroyed: () => false, mainFrame },
    senderFrame,
  });
  const item = { id: 'ledger-1', status: 'approved' };
  const writes = [
    ['record', proposalIpc.service.recordProposal],
    ['decide', proposalIpc.service.decideProposal],
    ['apply', proposalIpc.service.applyProposal],
  ] as const;
  for (const [action, write] of writes) {
    write.mockResolvedValue(item);
    const handler = proposalIpc.handlers.get(`proposal-ledger:${action}`)!;
    await expect(handler(event(2), { id: item.id })).resolves.toBe(item);
    await expect(handler(event(3), { id: item.id })).rejects.toThrow(
      'Main or thread window access required.'
    );
    await expect(handler(event(2, {}), { id: item.id })).rejects.toThrow(
      'Main or thread window access required.'
    );
    expect(write).toHaveBeenCalledTimes(1);
  }
});

it('projects cancellation after rereading a sparse execution receipt', async () => {
  const workspace = await realpath(tmpdir());
  const operationId = 'operation-1';
  const hostView = {
    owner: 'newcc-window-1',
    operation_id: operationId,
    proposal_id: 'proposal-1',
    status: 'confirmed',
    confirmation_id: 'confirmation-1',
    host_context: {
      owner: 'newcc-window-1',
      session_id: 'session-1',
      source_ref: 'mcp-stdio',
      workspace,
    },
  };
  const runHostCommand = vi
    .fn<(args: readonly string[]) => Promise<Record<string, unknown>>>()
    .mockResolvedValueOnce(hostView)
    .mockResolvedValueOnce(hostView)
    .mockResolvedValueOnce({ status: 'cancelled' })
    .mockResolvedValueOnce({ ...hostView, status: 'cancelled' });
  const projectRpeProposal = vi.fn<ProposalLedgerService['projectRpeProposal']>();
  const service = createRpeWorkflowService({
    runner: { runHostCommand },
    dbPath: 'host.sqlite',
    bundledOriaCoreVersion: '1.0',
    reviewLedger: { projectRpeProposal, listProposals: vi.fn(async () => []) },
  });
  await service.adoptMcpTask(1, { operationId, sessionId: 'session-1', workspace });
  expect(projectRpeProposal).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ state: 'confirmed' }),
    'approved'
  );

  await expect(service.executeOperation(1, operationId)).resolves.toMatchObject({
    status: 'cancelled',
  });

  expect(runHostCommand.mock.calls.map(([args]) => args[0])).toEqual([
    'show',
    'show',
    'execute',
    'show',
  ]);
  expect(projectRpeProposal).toHaveBeenLastCalledWith(
    expect.objectContaining({ sessionId: 'session-1' }),
    expect.objectContaining({ state: 'cancelled', operationId }),
    'rejected'
  );
});

describe('proposal card labels', () => {
  it.each([
    [
      { confirmLabel: 'Confirm plan', approvedBadgeLabel: 'Ready to run' },
      'Confirm plan',
      'Ready to run',
    ],
    [{}, 'Proceed', 'Proceeded with'],
  ])('renders the action and approval receipt labels for %j', async (labels, action, badge) => {
    const onReviewDecision = vi.fn(async () => 'approved' as const);
    render(
      <ProposalCard
        proposal={{ title: 'Release plan', status: 'pending' }}
        language="en"
        onReviewDecision={onReviewDecision}
        {...labels}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: action }));
    await screen.findByText(badge);
  });
});

const review: RpeProposalReview = {
  id: 'release-review',
  title: 'Release workflow',
  summary: 'Review the release',
  content: 'Deploy the release.',
  status: 'pending',
  operationId: 'release-operation',
  state: 'awaiting_confirmation',
  digest: 'release-digest',
  generation: 2,
  confirmationId: null,
  runId: null,
  errors: [],
};

function Reviews() {
  return useRpeProposalReviews('release-session', 'zh');
}

it('confirms the plan separately from the primary workflow run action', async () => {
  const confirmed: RpeProposalReview = {
    ...review,
    status: 'approved',
    state: 'confirmed',
    confirmationId: 'confirmation-1',
  };
  const listReviews = vi.fn().mockResolvedValueOnce([review]).mockResolvedValue([confirmed]);
  const confirmTask = vi.fn(async () => ({
    status: 'confirmed',
    confirmationId: 'confirmation-1',
  }));
  const executeOperation = vi.fn(async () => ({ status: 'succeeded', runId: 'run-1' }));
  vi.stubGlobal('electronAPI', { rpeWorkflow: { listReviews, confirmTask, executeOperation } });
  render(<Reviews />);

  fireEvent.click(await screen.findByRole('button', { name: '确认方案' }));

  expect(confirmTask).toHaveBeenCalledExactlyOnceWith({
    operationId: review.operationId,
    digest: review.digest,
    generation: review.generation,
  });
  expect(executeOperation).not.toHaveBeenCalled();
  await screen.findByText('已确认，待运行');
  const run = await screen.findByRole('button', { name: '运行工作流' });
  expect(run.classList.contains('bg-accent')).toBe(true);
});

it('warns about a missing attachment and rechecks it before a retry', async () => {
  const precheckAttachment = vi
    .fn()
    .mockResolvedValueOnce('missing_on_disk')
    .mockResolvedValue('ready');
  const executeOperation = vi.fn(async () => ({ status: 'succeeded', runId: 'run-1' }));
  vi.stubGlobal('electronAPI', {
    rpeWorkflow: {
      listReviews: async () => [{ ...review, status: 'approved', state: 'confirmed' }],
      precheckAttachment,
      executeOperation,
    },
  });
  render(<Reviews />);

  const run = await screen.findByRole<HTMLButtonElement>('button', { name: '运行工作流' });
  fireEvent.click(run);
  expect((await screen.findByRole('alert')).textContent).toContain('附件');
  expect(precheckAttachment).toHaveBeenCalledWith({
    operationId: review.operationId,
    removedInUi: false,
  });
  expect(executeOperation).not.toHaveBeenCalled();

  fireEvent.click(run);
  await waitFor(() => expect(executeOperation).toHaveBeenCalledExactlyOnceWith(review.operationId));
});

it('installs an accepted skill patch directly from its Starmap review', async () => {
  const proposal: RsiProposal = {
    id: 'skill-patch-1',
    kind: 'skill-patch',
    status: 'accepted',
    slot: 'coding',
    target: 'codex-cli:gpt-5',
    rationale: 'Check prerequisites before starting.',
    evidence: {
      samples: 5,
      occurrences: 3,
      memoryIndexSummary: { noteCount: 1, tokenEstimate: 10 },
    },
    verifierGate: 'skill-review',
  };
  const item = {
    id: 'ledger-1',
    stepId: proposal.id,
    sessionId: 'rsi',
    kind: 'skill',
    status: 'pending',
  };
  const list = vi.fn(async () => [item]);
  const decide = vi.fn(async () => ({ ...item, status: 'approved' }));
  const apply = vi.fn(async () => ({ ...item, status: 'applied' }));
  const snapshot: RsiReviewSnapshot = { proposals: [proposal], archiveCount: 0, archive: [] };
  vi.stubGlobal('electronAPI', {
    rsiListProposals: async () => snapshot,
    proposalLedger: { list, decide, apply },
  });
  render(<RsiEvolutionPanel zh refreshKey={0} />);

  fireEvent.click(screen.getByRole('button', { name: '演进提案' }));
  fireEvent.click(await screen.findByRole('button', { name: '安装到技能库' }));

  await screen.findByText('已安装到技能库。');
  expect(list).toHaveBeenCalledWith({ sessionId: 'rsi', kind: 'skill' });
  expect(decide).toHaveBeenCalledExactlyOnceWith(item.id, 'approved');
  expect(apply).toHaveBeenCalledExactlyOnceWith(item.id);
  expect(screen.queryByRole('button', { name: '安装到技能库' })).toBeNull();
});
