import { executorSummary } from './experience';
import type { ProposalLedgerService } from '../proposal-ledger/service';
import type { ProposalLedgerItem } from '../proposal-ledger/types';
import type { RpeProposalReview, RpeTaskLinkage, RpeTaskView } from './types';

export function projectRpeReview(
  ledger: Pick<ProposalLedgerService, 'projectRpeProposal'>,
  link: RpeTaskLinkage,
  view: RpeTaskView
): void {
  if (!view.proposalId || view.status === 'forbidden' || view.status === 'unknown') return;
  const status =
    view.status === 'succeeded' && view.runId
      ? 'applied'
      : view.status === 'cancelled' ||
          (view.status === 'stale' && view.errors.includes('capability_catalog_changed'))
        ? 'rejected'
        : view.confirmationId && view.status !== 'failed' && view.status !== 'interrupted'
          ? 'approved'
          : 'pending';
  const capability = typeof view.draft?.capability === 'string' ? view.draft.capability : null;
  ledger.projectRpeProposal(
    {
      sessionId: link.sessionId,
      stepId: `rpe-review:${link.operationId}`,
      kind: 'plan',
      format: 'markdown',
      title: capability ? `RPE · ${capability}` : 'RPE Harness',
      summary: view.summary ?? '',
      content: [
        view.summary,
        view.runId
          ? '实际执行 · ' +
            executorSummary(view.artifact) +
            (view.fallbackReason ? ' · 候选未通过，回退内置实现' : '')
          : null,
        '~~~json',
        JSON.stringify(
          {
            proposal: view.proposalId,
            digest: view.digest,
            generation: view.generation,
            draft: view.draft,
            requirements: view.requirements,
            provenance: view.provenance,
            sources: view.sources,
            missing: view.missing,
            artifact: view.artifact,
          },
          null,
          2
        ),
        '~~~',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      operationId: link.operationId,
      state: view.status,
      digest: view.digest,
      generation: view.generation,
      confirmationId: view.confirmationId,
      runId: view.runId,
      errors: view.errors,
    },
    status
  );
}

export function toRpeReview(item: ProposalLedgerItem): RpeProposalReview | null {
  if (!item.rpeReceipt || item.status === 'archived') return null;
  return {
    id: item.id,
    title: item.title ?? 'RPE Harness',
    summary: item.summary ?? '',
    content: item.content,
    status: item.status,
    ...item.rpeReceipt,
  };
}
