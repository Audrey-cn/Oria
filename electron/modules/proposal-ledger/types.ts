import type { RpeProposalReview } from '../../shared/rpe-workflow';

export type ProposalKind = 'memory' | 'skill' | 'plan' | 'deliverable';
export type ProposalFormat = 'markdown' | 'html';
export type ProposalScope = 'user' | 'project' | 'kernel';
export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'archived' | 'applied';
export type ProposalDecision = 'approved' | 'rejected' | 'archived';

export interface ProposalOption {
  id: string;
  label: string;
  summary?: string;
  format?: ProposalFormat;
  content?: string;
  artifactPath?: string;
}

export interface ProposalDecisionDetails {
  selectedOptionId?: string;
  comments?: string;
}

export interface ProposalSource {
  sessionId: string;
  runId?: string;
  stepId?: string;
  kernelId?: string;
}

export interface ProposalRecordInput extends ProposalSource, ProposalDecisionDetails {
  kind: ProposalKind;
  scope?: ProposalScope;
  name?: string;
  content: string;
  reason?: string;
  title?: string;
  summary?: string;
  format?: ProposalFormat;
  artifactPath?: string;
  authorBot?: string;
  reviewerBot?: string;
  options?: ProposalOption[];
}

export interface ProposalLedgerItem extends ProposalRecordInput {
  id: string;
  status: ProposalStatus;
  createdAt: string;
  updatedAt: string;
  decidedAt?: string;
  appliedAt?: string;
  appliedTarget?: string;
  rpeReceipt?: Pick<
    RpeProposalReview,
    'operationId' | 'state' | 'digest' | 'generation' | 'confirmationId' | 'runId' | 'errors'
  >;
}

export interface ProposalListFilter {
  status?: ProposalStatus;
  kind?: ProposalKind;
  sessionId?: string;
}

export interface ProposalLedgerStore {
  proposals: ProposalLedgerItem[];
}

export interface ProposalApplyOptions {
  workspaceRoot?: string;
}
