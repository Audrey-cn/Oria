import type { AgentRunEvent } from '../../../../entities/run';

export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';

export interface ChangedFileItem {
  kind: ChangeKind;
  filePath: string;
  raw: string;
  additions?: number;
  deletions?: number;
  status: ChangeReviewStatus;
}

export type ChangeReviewStatus = 'pending' | 'accepted' | 'reverted';

export function parseChangedFileLine(line: string): ChangedFileItem | null {
  const match = /^(added|modified|deleted|renamed|untracked):\s+(.+)$/.exec(line.trim());
  if (!match) return null;
  const pathWithStats = match[2].trim();
  const stats = /^(.*?)(?:\s+\(\+(\d+)\/-(\d+)\))?$/.exec(pathWithStats);
  return {
    kind: match[1] as ChangeKind,
    filePath: stats?.[1] || pathWithStats,
    raw: line,
    additions: stats?.[2] ? Number.parseInt(stats[2], 10) : undefined,
    deletions: stats?.[3] ? Number.parseInt(stats[3], 10) : undefined,
    status: 'pending',
  };
}

export function reviewStatusFromSummary(
  diffSummary?: AgentRunEvent['diffSummary']
): ChangeReviewStatus {
  if (diffSummary?.reviewStatus === 'accepted' || diffSummary?.reviewRequired === false) {
    return 'accepted';
  }
  if (diffSummary?.reviewStatus === 'reverted') {
    return 'reverted';
  }
  return 'pending';
}
