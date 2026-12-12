import type { AgentRunEvent, AgentTurnItemTarget } from '../../../entities/run';
import type { ArtifactTurnItem, ThreeStreamState } from './turnItemTypes';
import type { OutcomeArtifact, TurnOutcomeIndex } from '../../../entities/run';

export type WorkspaceCueKind =
  'file' | 'url' | 'preview' | 'artifact' | 'terminal' | 'changes' | 'text';
export type WorkspaceCueSource =
  'outcome' | 'artifact' | 'target' | 'diff' | 'terminal' | 'fallback';

export interface WorkspaceCue {
  id: string;
  kind: WorkspaceCueKind;
  title: string;
  description: string;
  value: string;
  source: WorkspaceCueSource;
  summary?: string;
}

export interface BuildWorkspaceCuesInput {
  outcomeIndex?: TurnOutcomeIndex;
  turnItems?: ThreeStreamState;
  runEvents?: AgentRunEvent[];
  fallbackUrls?: string[];
  changedFileCount?: number;
  terminalSessionCount?: number;
  terminalCwd?: string;
  workspaceTitle?: string;
  maxItems?: number;
}

export function buildWorkspaceCues({
  outcomeIndex,
  turnItems,
  runEvents = [],
  fallbackUrls = [],
  changedFileCount = 0,
  terminalSessionCount = 0,
  terminalCwd,
  workspaceTitle,
  maxItems = 5,
}: BuildWorkspaceCuesInput): WorkspaceCue[] {
  const cues: WorkspaceCue[] = [];
  const seen = new Set<string>();
  const addCue = (cue: WorkspaceCue | undefined) => {
    if (!cue || !cue.value.trim()) return;
    const key = cueKey(cue.kind, cue.value);
    if (seen.has(key)) return;
    seen.add(key);
    cues.push(cue);
  };

  outcomeIndex?.latest?.outputs.forEach((artifact) => addCue(outcomeArtifactToCue(artifact)));
  if (outcomeIndex?.latest?.changes?.hasChanges) {
    addCue({
      id: `outcome-change:${outcomeIndex.latest.id}`,
      kind: 'changes',
      title: 'File changes',
      description: String(outcomeIndex.latest.changes.fileCount),
      value: outcomeIndex.latest.runId || outcomeIndex.latest.id,
      source: 'outcome',
    });
  }

  turnItems?.artifactIndex.forEach((item) => {
    if (item.type === 'artifact') addCue(artifactItemToCue(item));
    if (item.type === 'outcome') {
      item.changedFiles?.forEach((file) =>
        addCue({
          id: `outcome-file:${file.path}`,
          kind: 'file',
          title: file.path.split('/').pop() || file.path,
          description: file.path,
          value: file.path,
          source: 'artifact',
        })
      );
    }
  });

  runEvents.forEach((event) => {
    const item = event.turnItem;
    item?.artifacts?.forEach((artifact) =>
      addCue(
        targetToCue(artifact.target, `artifact:${artifact.id}`, 'artifact', {
          title: artifact.title,
          summary: artifact.summary,
        })
      )
    );
    item?.targets?.forEach((target, index) =>
      addCue(targetToCue(target, `target:${item.itemId}:${index}`, 'target'))
    );
    if (item?.target) addCue(targetToCue(item.target, `target:${item.itemId}`, 'target'));
  });

  if (changedFileCount > 0) {
    addCue({
      id: 'changes',
      kind: 'changes',
      title: 'File changes',
      description: String(changedFileCount),
      value: String(changedFileCount),
      source: 'diff',
    });
  }

  if (terminalSessionCount > 0) {
    const value = terminalCwd || `${terminalSessionCount}`;
    addCue({
      id: 'terminal-session',
      kind: 'terminal',
      title: 'Terminal session',
      description: terminalCwd || `${terminalSessionCount} sessions`,
      value,
      source: 'terminal',
    });
  }

  fallbackUrls.forEach((url, index) =>
    addCue({
      id: `url-fallback:${index}`,
      kind: 'url',
      title: readableUrlTitle(url, workspaceTitle),
      description: url,
      value: url,
      source: 'fallback',
    })
  );

  return cues.slice(0, maxItems);
}

function outcomeArtifactToCue(artifact: OutcomeArtifact): WorkspaceCue {
  const kind: WorkspaceCueKind =
    artifact.kind === 'code'
      ? 'artifact'
      : artifact.kind === 'image'
        ? 'file'
        : artifact.kind === 'remote-file'
          ? 'url'
          : artifact.kind;
  return {
    id: `outcome:${artifact.id}`,
    kind,
    title: artifact.title,
    description: artifact.value,
    value: artifact.value,
    source: 'outcome',
    summary: artifact.summary,
  };
}

function artifactItemToCue(item: ArtifactTurnItem): WorkspaceCue | undefined {
  const kind = normalizeCueKind(item.artifactType);
  if (!kind || kind === 'text') return undefined;
  return {
    id: item.id,
    kind,
    title: item.title || cueTitle(kind, item.value),
    description: cueDescription(kind, item.value, item.summary),
    value: item.value,
    source: 'artifact',
    summary: item.summary,
  };
}

function targetToCue(
  target: AgentTurnItemTarget,
  id: string,
  source: WorkspaceCueSource,
  options: { title?: string; summary?: string } = {}
): WorkspaceCue | undefined {
  const kind = normalizeCueKind(target.type);
  if (!kind || kind === 'text') return undefined;
  return {
    id,
    kind,
    title: options.title || target.title || cueTitle(kind, target.value),
    description: cueDescription(kind, target.value, options.summary),
    value: target.value,
    source,
    summary: options.summary,
  };
}

function normalizeCueKind(kind: string): WorkspaceCueKind | undefined {
  if (kind === 'file') return 'file';
  if (kind === 'url') return 'url';
  if (kind === 'preview') return 'preview';
  if (kind === 'artifact') return 'artifact';
  if (kind === 'terminal') return 'terminal';
  if (kind === 'changes') return 'changes';
  if (kind === 'text') return 'text';
  return undefined;
}

function cueTitle(kind: WorkspaceCueKind, value: string) {
  if (kind === 'file') return value.split('/').pop() || value;
  if (kind === 'url' || kind === 'preview') return shortUrl(value) || value;
  if (kind === 'artifact') return 'Artifact';
  if (kind === 'terminal') return 'Terminal';
  if (kind === 'changes') return 'File changes';
  return value;
}

function cueDescription(kind: WorkspaceCueKind, value: string, summary?: string) {
  if (kind === 'file' || kind === 'url' || kind === 'preview') return value;
  return summary || value;
}

function readableUrlTitle(value: string, workspaceTitle?: string) {
  const title = workspaceTitle?.trim();
  if (title) return title;
  return shortUrl(value) || value;
}

function shortUrl(value: string) {
  try {
    const url = new URL(value);
    return url.hostname.replace(/^www\./, '');
  } catch {
    return value.replace(/^https?:\/\//, '').split(/[/?#]/)[0];
  }
}

function cueKey(kind: WorkspaceCueKind, value: string) {
  const normalized = value.trim().toLowerCase().replace(/\/+$/, '');
  if (kind === 'url' || kind === 'preview') return `web:${normalized}`;
  return `${kind}:${normalized}`;
}
