import { executorSummary } from './experience';
import type { ProposalLedgerService } from '../proposal-ledger/service';
import type { ProposalLedgerItem } from '../proposal-ledger/types';
import type { RpeProposalReview, RpeTaskLinkage, RpeTaskView } from './types';

// Put the actual Host draft before free-form review prose in the collapsed card.
function reviewSummary(view: RpeTaskView): string {
  const summary = view.summary ?? '';
  const execution = view.draft?.execution;
  if (view.draft?.capability !== 'json.normalize' || !execution || typeof execution !== 'object')
    return summary;
  const { input_path: source, output_path: target, style } = execution as Record<string, unknown>;
  const name = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,119}\.json$/u;
  if (
    typeof source !== 'string' ||
    typeof target !== 'string' ||
    !name.test(source) ||
    !name.test(target) ||
    (style !== 'pretty' && style !== 'minify')
  )
    return summary;
  return `${style === 'pretty' ? '格式化' : '压缩'} · ${source} → ${target} · ${summary}`;
}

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
      summary: reviewSummary(view),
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
