import type { TurnOutcomeIndex } from '../../../entities/run';
import { isDeliverableArtifactPath } from '../../../shared/lib/localArtifacts';
import type { ArtifactRecord, WorkspaceTarget } from '../../chat-shell';

export interface SessionOverviewArtifact {
  id: string;
  title: string;
  updatedAt: number;
  target: WorkspaceTarget;
}

const DELIVERABLE_LANGUAGES = new Set(['md', 'markdown', 'html', 'htm', 'svg', 'csv']);

/** Overview lists finished documents and media, never arbitrary source files. */
export function buildSessionOverviewArtifacts(
  sessionId: string,
  records: readonly ArtifactRecord[],
  outcomes?: TurnOutcomeIndex | null
): SessionOverviewArtifact[] {
  const items = new Map<string, SessionOverviewArtifact>();
  for (const record of records) {
    if (record.sessionId !== sessionId) continue;
    if (record.kind === 'code' && !DELIVERABLE_LANGUAGES.has(record.language.toLowerCase()))
      continue;
    // An explicit filename must pass the allowlist, even on an HTML/SVG record.
    if (/\.[a-z0-9]+$/i.test(record.title) && !isDeliverableArtifactPath(record.title)) continue;
    items.set(`artifact:${record.id}`, {
      id: record.id,
      title: record.title || record.slug,
      updatedAt: record.updatedAt,
      target: {
        view: 'artifact',
        artifact: { type: 'artifact', artifactId: record.id },
        source: 'task-outcome',
      },
    });
  }
  for (const outcome of outcomes?.all ?? []) {
    if (outcome.sessionId !== sessionId) continue;
    for (const output of outcome.outputs) {
      if (
        output.source === 'registry' ||
        !['file', 'image', 'remote-file', 'url', 'preview'].includes(output.kind)
      )
        continue;
      if (!isDeliverableArtifactPath(output.value.split(/[?#]/, 1)[0])) continue;
      const remote = /^https?:\/\//i.test(output.value);
      items.set(`file:${output.value}`, {
        id: `file:${output.value}`,
        title: output.title || output.value.replaceAll('\\', '/').split('/').at(-1) || output.value,
        updatedAt: outcome.updatedAt.getTime(),
        target: remote
          ? { view: 'preview', previewUrl: output.value, source: 'task-outcome' }
          : {
              view: 'file',
              artifact: { type: 'file', path: output.value },
              source: 'task-outcome',
            },
      });
    }
  }
  return [...items.values()].sort((left, right) => right.updatedAt - left.updatedAt);
}
