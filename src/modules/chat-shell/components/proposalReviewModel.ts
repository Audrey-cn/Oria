import type { RunProposal } from '../../../entities/run';

export type ProposalApplyUnavailableReason = 'needs-workspace' | 'unsupported-target';

export interface ProposalApplyAvailability {
  canApply: boolean;
  reason?: ProposalApplyUnavailableReason;
}

export interface ProposalApplyOptions {
  workspaceRoot?: string;
}

export function getProposalApplyAvailability(
  proposal: RunProposal,
  workspaceRoot?: string
): ProposalApplyAvailability {
  if (proposal.kind === 'skill') {
    return { canApply: true };
  }

  if (proposal.kind === 'memory' && proposal.scope === 'project') {
    return workspaceRoot ? { canApply: true } : { canApply: false, reason: 'needs-workspace' };
  }

  return { canApply: false, reason: 'unsupported-target' };
}

export function getProposalApplyOptions(
  proposal: RunProposal,
  workspaceRoot?: string
): ProposalApplyOptions | undefined {
  const availability = getProposalApplyAvailability(proposal, workspaceRoot);
  if (!availability.canApply) return undefined;
  if (proposal.kind === 'memory' && proposal.scope === 'project') {
    return { workspaceRoot };
  }
  return {};
}
