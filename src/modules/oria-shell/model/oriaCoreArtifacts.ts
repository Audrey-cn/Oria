import type { ArtifactKind, ArtifactRecord } from '../../chat-shell';

export type ArtifactFilter = 'all' | ArtifactKind;

export const ARTIFACT_FILTERS: readonly ArtifactFilter[] = ['all', 'code', 'html', 'svg'];

export function artifactKindCounts(
  records: readonly ArtifactRecord[]
): Record<ArtifactFilter, number> {
  const counts: Record<ArtifactFilter, number> = { all: records.length, code: 0, html: 0, svg: 0 };
  for (const record of records) counts[record.kind] += 1;
  return counts;
}

export function filterArtifacts(
  records: readonly ArtifactRecord[],
  filter: ArtifactFilter,
  sessionId: string | null
): ArtifactRecord[] {
  return records.filter(
    (record) =>
      (filter === 'all' || record.kind === filter) && (!sessionId || record.sessionId === sessionId)
  );
}

export function shortSessionLabel(sessionId: string): string {
  return sessionId.length > 12 ? `#${sessionId.slice(-8)}` : sessionId;
}

export interface ArtifactSessionGroup {
  artifacts: ArtifactRecord[];
  label: string;
  sessionId: string;
}

/** Records arrive newest-first; grouping preserves that order per session. */
export function groupArtifactsBySession(
  records: readonly ArtifactRecord[],
  sessionTitles: Readonly<Record<string, string>> | undefined
): ArtifactSessionGroup[] {
  const groups: ArtifactSessionGroup[] = [];
  const bySession = new Map<string, ArtifactSessionGroup>();

  for (const record of records) {
    let group = bySession.get(record.sessionId);
    if (!group) {
      // Artifact records retain the public session ID from the version that created them.
      const currentId = record.sessionId.replace(/^hermes-profile:/, 'oria-core-profile:');
      const title = (sessionTitles?.[currentId] ?? sessionTitles?.[record.sessionId])?.trim();
      group = {
        sessionId: record.sessionId,
        label: title || shortSessionLabel(record.sessionId),
        artifacts: [],
      };
      bySession.set(record.sessionId, group);
      groups.push(group);
    }
    group.artifacts.push(record);
  }

  return groups;
}
