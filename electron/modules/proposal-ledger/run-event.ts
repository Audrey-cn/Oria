import type { AgentRunEventPayload } from '../agent-bridge/types';
import type { ProposalLedgerItem } from './types';

export function proposalItemToRunEvent(
  proposal: ProposalLedgerItem,
  options: { order: number; stepId?: string; kernelId?: string }
): AgentRunEventPayload {
  const stepId =
    options.stepId ??
    proposal.stepId ??
    `${proposal.runId ?? 'proposal'}:${proposal.kind}:${proposal.id}`;
  return {
    eventType: 'run:tool-result',
    runId: proposal.runId ?? 'proposal-review',
    stepId,
    order: options.order,
    kind: proposal.kind,
    title:
      proposal.kind === 'memory'
        ? `Memory proposal: ${proposal.scope ?? 'project'}`
        : `Skill proposal: ${proposal.name ?? 'unnamed'}`,
    detail: proposal.reason,
    input: {
      proposalId: proposal.id,
      proposalStatus: proposal.status,
      proposalType: proposal.kind,
      ...(proposal.scope ? { scope: proposal.scope } : {}),
      ...(proposal.name ? { name: proposal.name } : {}),
      ...((proposal.kernelId ?? options.kernelId)
        ? { kernelId: proposal.kernelId ?? options.kernelId }
        : {}),
    },
    result: proposal.content,
    status: 'complete',
  };
}
