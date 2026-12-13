import { loadRpeProposalReviews } from '../../src/modules/oria-shell';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { BotActivityPopover } from '../../src/modules/bot-shell/components/BotActivityPopover';
import { BotTaskDeliveryCard } from '../../src/modules/bot-shell/components/BotTaskDeliveryCard';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const task = {
  id: 't',
  title: 'Normalize',
  botId: 'bot',
  sessionId: 'bot-session',
  backend: 'oriaCore',
  status: 'completed',
  tier: 'short',
  approvals: [],
  delivery: {
    artifacts: [],
    summary: 'Prepared',
    durationMs: 12,
    tokenUsage: { total: 10 },
    acknowledgedAt: null,
    oracleCheck: {
      state: 'pending',
      attempts: 1,
      session: {
        sessionId: 'bot-session',
        profile: 'bot',
        workspace: '/w',
        operationHints: ['source'],
      },
    },
    oracleReceipt: {
      operationId: 'source',
      status: 'awaiting_confirmation',
      verifiedAt: 1,
      digest: 'old',
      proposalId: 'old',
      runId: null,
    },
  },
} as unknown as BotTaskRecord;

it('opens a review on demand, confirms the new digest, and requires an independent run click', async () => {
  const review = {
    id: 'r',
    title: 'Normalize',
    summary: 'Read this first',
    content: 'Working draft',
    status: 'pending',
    operationId: 'target',
    state: 'awaiting_confirmation',
    digest: 'new',
    generation: 1,
    confirmationId: null,
    runId: null,
    errors: [],
  };
  const claimBotProposal = vi.fn(async () => ({
    operationId: 'target',
    sessionId: 'target-session',
  }));
  const listReviews = vi
    .fn()
    .mockResolvedValueOnce([review])
    .mockResolvedValue([
      { ...review, status: 'approved', state: 'confirmed', confirmationId: 'approved' },
    ]);
  const confirmTask = vi.fn(async () => ({ status: 'confirmed', confirmationId: 'approved' }));
  const executeOperation = vi.fn(async () => ({ status: 'succeeded', runId: 'run' }));
  vi.stubGlobal('electronAPI', {
    rpeWorkflow: { claimBotProposal, listReviews, confirmTask, executeOperation },
  });
  render(<BotTaskDeliveryCard task={task} onAcknowledge={vi.fn()} />);
  expect(screen.getByText('等待你确认')).toBeTruthy();
  expect(claimBotProposal).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '接手并审阅' }));
  // The first lazy import may still be compiling on a cold, parallel test worker.
  // Wait for the real module after the click, then test the approval UI independently.
  await act(async () => {
    await loadRpeProposalReviews();
  });
  const confirm = await screen.findByRole('button', { name: '确认方案' });
  expect(claimBotProposal).toHaveBeenCalledExactlyOnceWith({ taskId: 't', operationId: 'source' });
  expect(listReviews).toHaveBeenCalledWith({ sessionId: 'target-session' });
  expect(confirmTask).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  const run = await screen.findByRole('button', { name: '运行工作流' });
  expect(confirmTask).toHaveBeenCalledExactlyOnceWith({
    operationId: 'target',
    digest: 'new',
    generation: 1,
  });
  expect(executeOperation).not.toHaveBeenCalled();
  fireEvent.click(run);
  await waitFor(() => expect(executeOperation).toHaveBeenCalledExactlyOnceWith('target'));
});

it('leaves the action available when a previous claim needs recovery', async () => {
  const claimBotProposal = vi.fn().mockRejectedValue(Error('unavailable'));
  vi.stubGlobal('electronAPI', { rpeWorkflow: { claimBotProposal, listReviews: vi.fn() } });
  render(<BotTaskDeliveryCard task={task} onAcknowledge={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '接手并审阅' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('button', { name: '接手并审阅' }).hasAttribute('disabled')).toBe(false);
});

it('offers only a read-only check when the Host has not verified a tool hint', async () => {
  const checkBotReceipt = vi.fn(async () => undefined);
  const claimBotProposal = vi.fn();
  const delivery = {
    ...task.delivery!,
    oracleReceipt: undefined,
    oracleCheck: { ...task.delivery!.oracleCheck!, state: 'unavailable' as const },
  };
  vi.stubGlobal('electronAPI', {
    rpeWorkflow: { claimBotProposal, checkBotReceipt, listReviews: vi.fn() },
  });
  render(<BotTaskDeliveryCard task={{ ...task, delivery }} onAcknowledge={vi.fn()} />);
  expect(screen.queryByRole('button', { name: '接手并审阅' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '检查回执' }));
  await waitFor(() => expect(checkBotReceipt).toHaveBeenCalledExactlyOnceWith({ taskId: 't' }));
  expect(claimBotProposal).not.toHaveBeenCalled();
});

it('keeps a short Bot task that needs human action out of clearable completions', () => {
  render(<BotActivityPopover tasks={[task]} language="zh" />);
  fireEvent.click(screen.getByRole('button', { name: '活动 · 1' }));
  expect(screen.getByRole('region', { name: '需处理' }).textContent).toContain('等待你确认');
  expect(screen.queryByRole('button', { name: '清除已完成' })).toBeNull();
});
