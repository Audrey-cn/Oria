import type { ArtifactIndexItem, ArtifactTurnItem, OutcomeTurnItem } from './turnItemTypes';

export interface ArtifactIndexQuery {
  artifactType?: ArtifactTurnItem['artifactType'];
  sessionId?: string;
}

export function queryArtifacts(
  index: ArtifactIndexItem[],
  query: ArtifactIndexQuery
): ArtifactIndexItem[] {
  return index.filter((item) => {
    if (query.artifactType && item.type === 'artifact') {
      if ((item as ArtifactTurnItem).artifactType !== query.artifactType) return false;
    }
    if (query.sessionId && item.sessionId !== query.sessionId) return false;
    return true;
  });
}

export function getFileArtifacts(index: ArtifactIndexItem[]): ArtifactTurnItem[] {
  return index.filter(
    (item): item is ArtifactTurnItem => item.type === 'artifact' && item.artifactType === 'file'
  );
}

export function getUrlArtifacts(index: ArtifactIndexItem[]): ArtifactTurnItem[] {
  return index.filter(
    (item): item is ArtifactTurnItem => item.type === 'artifact' && item.artifactType === 'url'
  );
}

export function getPreviewArtifacts(index: ArtifactIndexItem[]): ArtifactTurnItem[] {
  return index.filter(
    (item): item is ArtifactTurnItem =>
      item.type === 'artifact' && (item.artifactType === 'preview' || item.artifactType === 'url')
  );
}

export function getOutcome(index: ArtifactIndexItem[]): OutcomeTurnItem | undefined {
  return index.find((item): item is OutcomeTurnItem => item.type === 'outcome');
}

export function getChangedFileCount(index: ArtifactIndexItem[]): number {
  const outcome = getOutcome(index);
  return outcome?.changedFiles?.length ?? 0;
}
