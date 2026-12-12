/**
 * Mappers between internal service types and public API types.
 */

import type { ContextPack } from '../context-engine/types';
import type { ChangeSummary, ChangeStatus } from '../change-tracker/types';
import type { AgentRunContextPack, AgentRunDiffSummary } from './types';

export function contextPackToRunMetadata(pack: ContextPack): AgentRunContextPack {
  return {
    version: pack.version,
    createdAt: pack.createdAt,
    model: pack.model,
    summary: pack.summary,
    budget: {
      budgetTokens: pack.budget.budgetTokens,
      estimatedTokens: pack.budget.estimatedTokens,
      remainingTokens: pack.budget.remainingTokens,
      usageRatio: pack.budget.usageRatio,
      warningThreshold: pack.budget.warningThreshold,
      compactThreshold: pack.budget.compactThreshold,
      pressure: pack.budget.pressure,
      itemCount: pack.budget.itemCount,
      truncatedItemCount: pack.budget.truncatedItemCount,
      byKind: Object.fromEntries(
        Object.entries(pack.budget.byKind).filter(([, value]) => typeof value === 'number')
      ) as Record<string, number>,
      byBucket: pack.budget.byBucket,
    },
    items: pack.items.map((item) => ({
      id: item.id,
      kind: item.kind,
      title: item.title,
      source: item.source,
      target: item.target,
      estimatedTokens: item.estimatedTokens,
      truncated: item.truncated,
      control: item.control,
    })),
    compaction: pack.compaction,
  };
}

export function changeSummaryToRunDiffSummary(
  summary: ChangeSummary,
  reviewStatuses?: Record<string, ChangeStatus>
): AgentRunDiffSummary {
  const additions = summary.changedFiles.reduce((sum, file) => sum + (file.additions ?? 0), 0);
  const deletions = summary.changedFiles.reduce((sum, file) => sum + (file.deletions ?? 0), 0);

  const files = summary.changedFiles.map((file) => ({
    path: file.path,
    kind: file.kind,
    additions: file.additions,
    deletions: file.deletions,
    reviewStatus: reviewStatuses?.[file.path],
  }));

  return {
    rootPath: summary.rootPath,
    backend: summary.backend,
    fileCount: summary.changedFiles.length,
    additions,
    deletions,
    hasChanges: summary.changedFiles.length > 0,
    reviewStatus: aggregateReviewStatus(files.map((file) => file.reviewStatus)),
    files,
  };
}

/** Roll per-file review statuses into a single summary status. */
function aggregateReviewStatus(
  statuses: Array<ChangeStatus | undefined>
): AgentRunDiffSummary['reviewStatus'] {
  const present = statuses.filter((status): status is ChangeStatus => Boolean(status));
  if (present.length === 0) return undefined;
  const unique = new Set(present);
  // Treat any file without an explicit decision as still pending.
  if (present.length < statuses.length) unique.add('pending');
  if (unique.size === 1) return [...unique][0];
  return 'mixed';
}
