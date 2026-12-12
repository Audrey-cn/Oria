import { describe, expect, it } from 'vitest';
import {
  getProposalApplyAvailability,
  getProposalApplyOptions,
} from '../../src/modules/chat-shell/components/proposalReviewModel';
import type { RunProposal } from '../../src/entities/run';

const baseProposal: RunProposal = {
  sessionId: 'session-1',
  kind: 'memory',
  content: 'Remember the project preference.',
};

describe('proposal review model', () => {
  it('allows skill proposals to apply without a workspace root', () => {
    const proposal: RunProposal = {
      ...baseProposal,
      kind: 'skill',
      name: 'NewCC Protocol',
    };

    expect(getProposalApplyAvailability(proposal, undefined)).toEqual({ canApply: true });
    expect(getProposalApplyOptions(proposal, undefined)).toEqual({});
  });

  it('requires a workspace root before applying project memory proposals', () => {
    const proposal: RunProposal = {
      ...baseProposal,
      kind: 'memory',
      scope: 'project',
    };

    expect(getProposalApplyAvailability(proposal, undefined)).toEqual({
      canApply: false,
      reason: 'needs-workspace',
    });
    expect(getProposalApplyOptions(proposal, '/workspace/new-cc')).toEqual({
      workspaceRoot: '/workspace/new-cc',
    });
  });

  it('keeps unsupported memory scopes out of direct apply', () => {
    const proposal: RunProposal = {
      ...baseProposal,
      kind: 'memory',
      scope: 'user',
    };

    expect(getProposalApplyAvailability(proposal, '/workspace/new-cc')).toEqual({
      canApply: false,
      reason: 'unsupported-target',
    });
    expect(getProposalApplyOptions(proposal, '/workspace/new-cc')).toBeUndefined();
  });
});
