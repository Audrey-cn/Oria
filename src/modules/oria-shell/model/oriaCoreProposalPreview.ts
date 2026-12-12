import {
  composeUnifiedProposalMarkdown,
  proposalPreviewDocument,
  type Proposal,
  type ProposalOption,
} from '../../../shared/lib/proposal';
import type { ProposalStageControls } from '../../../shared/ui/ProposalCard';
import type { OriaCoreResolvedPreviewTarget } from './desktop-workspace-state';

export interface OriaCoreProposalReview {
  controls?: ProposalStageControls;
  status?: Proposal['status'];
  optionId?: string;
  options?: ProposalOption[];
  selectOption: (id: string) => void;
}

export function workbenchProposalDocument(proposal: Proposal, selectedOptionId?: string) {
  return proposalPreviewDocument(
    proposal,
    composeUnifiedProposalMarkdown(proposal) ? undefined : selectedOptionId
  );
}

export function proposalDocumentTarget(
  proposal: Proposal,
  selectedOptionId?: string
): Extract<OriaCoreResolvedPreviewTarget, { kind: 'file' }> {
  const { option, inline, fallback, format } = workbenchProposalDocument(
    proposal,
    selectedOptionId
  );
  const content = inline ?? fallback;
  const html = format === 'html';
  const path = `proposal:${encodeURIComponent(proposal.id ?? proposal.title)}:${encodeURIComponent(option?.id ?? 'main')}.${html ? 'html' : 'md'}`;
  return {
    kind: 'file',
    source: path,
    label: proposal.title,
    path,
    virtual: true,
    previewKind: 'text',
    language: html ? 'html' : 'markdown',
    content,
    byteSize: new TextEncoder().encode(content).byteLength,
    truncated: false,
  };
}

/** Reconstruct a read-only document only when its saved identity has one matching ledger item. */
export async function restoreProposalDocument(sessionId: string, path: string) {
  const match = /^proposal:([^:]+):([^:]+)\.(?:md|html)$/.exec(path);
  if (!match) return null;
  const key = decodeURIComponent(match[1]);
  const option = decodeURIComponent(match[2]);
  const entries = await window.electronAPI?.proposalLedger?.list({ sessionId });
  const matching = entries?.filter(
    (item) =>
      item.sessionId === sessionId && (item.id === key || item.stepId === key || item.title === key)
  );
  if (matching?.length !== 1) return null;
  const item = matching[0];
  const proposal: Proposal = {
    id: key,
    title: item.title ?? key,
    summary: item.summary,
    content: item.content,
    options: item.options,
    format: item.format,
    artifactPath: item.artifactPath,
    selectedOptionId: item.selectedOptionId,
  };
  const document = proposalDocumentTarget(proposal, option === 'main' ? undefined : option);
  return document.path === path ? document : null;
}
