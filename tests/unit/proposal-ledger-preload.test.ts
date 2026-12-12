import { describe, expect, it, vi } from 'vitest';
import { createProposalLedgerApi } from '../../electron/preload-api/proposal-ledger';

describe('proposal ledger preload API', () => {
  it('uses the proposal ledger IPC channels', async () => {
    const invoke = vi.fn(async (_channel: string, payload?: unknown) => payload ?? []);
    const api = createProposalLedgerApi({ invoke } as never);

    await api.list({ status: 'pending' });
    await api.record({
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'memory-project',
      kind: 'memory',
      scope: 'project',
      content: 'Prefer cooperative JSONL.',
    });
    await api.decide('proposal-1', 'approved');
    await api.apply('proposal-1', { workspaceRoot: '/tmp/workspace' });

    expect(invoke.mock.calls).toEqual([
      ['proposal-ledger:list', { status: 'pending' }],
      [
        'proposal-ledger:record',
        {
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'memory-project',
          kind: 'memory',
          scope: 'project',
          content: 'Prefer cooperative JSONL.',
        },
      ],
      ['proposal-ledger:decide', { id: 'proposal-1', decision: 'approved' }],
      ['proposal-ledger:apply', { id: 'proposal-1', options: { workspaceRoot: '/tmp/workspace' } }],
    ]);
  });
});

it('passes selected option and comments to the decision IPC boundary', async () => {
  const invoke = vi.fn(async (_channel: string, payload?: unknown) => payload);
  const api = createProposalLedgerApi({ invoke } as never);
  await api.decide('existing-ledger-id', 'approved', {
    selectedOptionId: 'b',
    comments: 'Ship canary',
  });
  expect(invoke).toHaveBeenCalledWith('proposal-ledger:decide', {
    id: 'existing-ledger-id',
    decision: 'approved',
    details: { selectedOptionId: 'b', comments: 'Ship canary' },
  });
});
