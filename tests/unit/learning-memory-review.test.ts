import { describe, expect, it } from 'vitest';
import { recordMemoryProposalFromText } from '@electron/modules/memory/service';
import type { ProposalLedgerItem, ProposalRecordInput } from '@electron/modules/proposal-ledger';
import { proposalItemToRunEvent } from '@electron/modules/proposal-ledger/run-event';

function proposalLedgerSpy() {
  const recorded: ProposalRecordInput[] = [];
  return {
    recorded,
    ledger: {
      async recordProposal(input: ProposalRecordInput): Promise<ProposalLedgerItem> {
        recorded.push(input);
        return {
          ...input,
          id: `proposal-${recorded.length}`,
          status: 'pending',
          createdAt: '2026-07-28T00:00:00.000Z',
          updatedAt: '2026-07-28T00:00:00.000Z',
        };
      },
    },
  };
}

describe('review-first automatic memory', () => {
  it('creates a redacted pending project proposal without changing recalled memory', async () => {
    const { ledger, recorded } = proposalLedgerSpy();

    const proposals = await recordMemoryProposalFromText(
      'Always use api_key="supersecretvalue" for local tests.',
      {
        memoryPolicy: 'proposal',
        projectId: '/workspace/demo',
        sessionId: 'session-1',
        ledger,
      }
    );

    expect(proposals).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      sessionId: 'session-1',
      kind: 'memory',
      scope: 'project',
    });
    expect(recorded[0].content).toContain('[REDACTED]');
    expect(recorded[0].content).not.toContain('supersecretvalue');

    const event = proposalItemToRunEvent(proposals[0], { order: 2 });
    expect(event).toMatchObject({
      eventType: 'run:tool-result',
      kind: 'memory',
      input: {
        proposalId: 'proposal-1',
        proposalStatus: 'pending',
        proposalType: 'memory',
        scope: 'project',
      },
    });
    expect(event.result).toContain('[REDACTED]');
    expect(event.result).not.toContain('supersecretvalue');
  });

  it('creates no durable artifact when memory policy is disabled', async () => {
    const { ledger, recorded } = proposalLedgerSpy();

    const proposals = await recordMemoryProposalFromText('Always reply in Chinese.', {
      memoryPolicy: 'disabled',
      projectId: '/workspace/demo',
      sessionId: 'session-2',
      ledger,
    });

    expect(proposals).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('gives every extracted proposal a distinct ordered review event', async () => {
    const { ledger } = proposalLedgerSpy();
    const proposals = await recordMemoryProposalFromText(
      'Always use pnpm for scripts. Never commit generated output.',
      {
        memoryPolicy: 'proposal',
        projectId: '/workspace/demo',
        sessionId: 'session-many',
        runId: 'run-many',
        ledger,
      }
    );

    const events = proposals.map((proposal, index) =>
      proposalItemToRunEvent(proposal, {
        order: index + 4,
        stepId: `run-many:memory-proposal:${index + 1}`,
      })
    );
    expect(events).toHaveLength(2);
    expect(new Set(events.map((event) => event.stepId)).size).toBe(2);
    expect(events.map((event) => event.order)).toEqual([4, 5]);
  });
});
