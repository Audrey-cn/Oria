import type { AgentRunEvent, AgentTurnItemTarget, DiffSummary } from './types';
import { extractLegacyOutcomeArtifacts } from './legacyOutcomeFallback';

interface OutcomeArtifactTurnItem {
  id: string;
  sessionId: string;
  runId?: string;
  type: 'artifact';
  artifactType: 'file' | 'url' | 'terminal' | 'changes' | 'preview' | 'text';
  value: string;
  title: string;
  summary?: string;
}

interface OutcomeTurnItems {
  artifactIndex: Array<OutcomeArtifactTurnItem | { type: 'outcome'; sessionId: string }>;
}

interface RegisteredOutcomeArtifact {
  id: string;
  sessionId: string;
  title: string;
  versions: Array<{ content: string }>;
}

export type OutcomeStatus = 'running' | 'complete' | 'error' | 'cancelled';
export type OutcomeArtifactKind =
  'file' | 'url' | 'preview' | 'code' | 'image' | 'remote-file' | 'terminal';
export type OutcomeArtifactSource = 'structured' | 'registry' | 'legacy-run-block' | 'legacy-text';

export interface OutcomeArtifact {
  id: string;
  kind: OutcomeArtifactKind;
  value: string;
  title: string;
  source: OutcomeArtifactSource;
  summary?: string;
}

export interface OutcomeChanges extends DiffSummary {
  stepIds?: string[];
}

export interface TurnOutcome {
  /** User message that opened this turn, or the first visible assistant for a partial history. */
  anchorMessageId?: string;
  /** Session events with no identifiable turn stay in the session file list. */
  scope?: 'session';
  id: string;
  sessionId: string;
  runId?: string;
  status: OutcomeStatus;
  startedAt: Date;
  updatedAt: Date;
  outputs: OutcomeArtifact[];
  changes?: OutcomeChanges;
}

export interface TurnOutcomeIndex {
  all: TurnOutcome[];
  byRunId: Record<string, TurnOutcome>;
  latest?: TurnOutcome;
}

export interface BuildTurnOutcomeIndexInput {
  sessionId: string;
  events: AgentRunEvent[];
  turnItems: OutcomeTurnItems;
  registeredArtifacts: RegisteredOutcomeArtifact[];
  legacyContent?: string;
}

export function isTerminalTurnOutcome(
  outcome: TurnOutcome | null | undefined
): outcome is TurnOutcome {
  return Boolean(
    outcome &&
    (outcome.status === 'complete' || outcome.status === 'error' || outcome.status === 'cancelled')
  );
}

export function buildTurnOutcomeIndex({
  sessionId,
  events,
  turnItems,
  registeredArtifacts,
  legacyContent = '',
}: BuildTurnOutcomeIndexInput): TurnOutcomeIndex {
  const byRunId: Record<string, TurnOutcome> = {};

  for (const event of events) {
    if (event.sessionId !== sessionId) continue;
    const runId = event.runId || `session:${sessionId}`;
    const timestamp = asDate(event.timestamp);
    const existing = byRunId[runId];
    const outcome =
      existing ??
      ({
        id: runId,
        sessionId,
        runId: event.runId,
        status: 'running',
        startedAt: timestamp,
        updatedAt: timestamp,
        outputs: [],
      } satisfies TurnOutcome);

    outcome.updatedAt = timestamp;
    outcome.status = statusForEvent(event, outcome.status);
    addStructuredOutputs(outcome.outputs, event);
    if (event.diffSummary?.hasChanges) {
      outcome.changes = {
        ...event.diffSummary,
        stepIds: event.id ? [event.id] : undefined,
      };
    }
    byRunId[runId] = outcome;
  }

  const all = Object.values(byRunId).sort(
    (left, right) => left.updatedAt.getTime() - right.updatedAt.getTime()
  );
  const latest = all.at(-1);
  if (latest) {
    turnItems.artifactIndex.forEach((item) => {
      if (item.type !== 'artifact' || item.sessionId !== sessionId) return;
      const targetOutcome = (item.runId && byRunId[item.runId]) || latest;
      const output = artifactTurnItemToOutput(item);
      if (output) addOutput(targetOutcome.outputs, output);
    });
    registeredArtifacts
      .filter(
        (artifact) =>
          artifact.sessionId === sessionId && artifactBelongsToContent(artifact, legacyContent)
      )
      .forEach((artifact) =>
        addOutput(latest.outputs, {
          id: artifact.id,
          kind: 'code',
          value: artifact.id,
          title: artifact.title,
          source: 'registry',
        })
      );
    extractLegacyOutcomeArtifacts(legacyContent).forEach((artifact) =>
      addOutput(latest.outputs, artifact)
    );
  }
  return { all, byRunId, latest };
}

function artifactBelongsToContent(artifact: RegisteredOutcomeArtifact, content: string): boolean {
  if (!content.trim()) return false;
  return artifact.versions.some((version) => {
    const artifactContent = version.content.trim();
    return Boolean(artifactContent && content.includes(artifactContent));
  });
}

function artifactTurnItemToOutput(item: OutcomeArtifactTurnItem): OutcomeArtifact | undefined {
  const value = item.value.trim();
  if (!value) return undefined;
  const kind = artifactTypeToKind(item.artifactType, value);
  if (!kind) return undefined;
  return {
    id: item.id,
    kind,
    value,
    title: item.title.trim() || value,
    source: 'structured',
    ...(item.summary?.trim() ? { summary: item.summary.trim() } : {}),
  };
}

function artifactTypeToKind(
  type: OutcomeArtifactTurnItem['artifactType'],
  value: string
): OutcomeArtifactKind | undefined {
  if (type === 'file') return isImagePath(value) ? 'image' : 'file';
  if (type === 'url') return 'url';
  if (type === 'preview') return 'preview';
  if (type === 'terminal') return 'terminal';
  return undefined;
}

function addStructuredOutputs(outputs: OutcomeArtifact[], event: AgentRunEvent): void {
  const item = event.turnItem;
  if (!item) return;

  item.artifacts?.forEach((artifact) => {
    const output = targetToOutput(artifact.target, artifact.id, artifact.title, artifact.summary);
    if (output) addOutput(outputs, output);
  });

  const targets = [item.target, ...(item.targets ?? [])].filter(
    (target): target is AgentTurnItemTarget => Boolean(target)
  );
  targets.forEach((target, index) => {
    const output = targetToOutput(
      target,
      `${item.itemId}:target:${index}`,
      target.title ||
        (target.type === 'file'
          ? target.value.replaceAll('\\', '/').split('/').at(-1)
          : undefined) ||
        item.title ||
        event.title,
      item.summary
    );
    if (output) addOutput(outputs, output);
  });
}

function targetToOutput(
  target: AgentTurnItemTarget,
  id: string,
  title: string,
  summary?: string
): OutcomeArtifact | undefined {
  const value = target.value.trim();
  if (!value) return undefined;
  const kind = targetKind(target);
  if (!kind) return undefined;
  return {
    id,
    kind,
    value,
    title: title.trim() || value,
    source: 'structured',
    ...(summary?.trim() ? { summary: summary.trim() } : {}),
  };
}

function targetKind(target: AgentTurnItemTarget): OutcomeArtifactKind | undefined {
  if (target.type === 'file') return isImagePath(target.value) ? 'image' : 'file';
  if (target.type === 'url') return 'url';
  if (target.type === 'preview') return 'preview';
  if (target.type === 'terminal') return 'terminal';
  return undefined;
}

function addOutput(outputs: OutcomeArtifact[], candidate: OutcomeArtifact): void {
  const identity = outputIdentity(candidate);
  if (outputs.some((output) => outputIdentity(output) === identity)) return;
  outputs.push(candidate);
}

function outputIdentity(output: OutcomeArtifact): string {
  return `${output.kind}:${normalizeValue(output.value)}`;
}

function normalizeValue(value: string): string {
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).toString();
    } catch {
      return trimmed;
    }
  }
  return trimmed.replaceAll('\\', '/');
}

function isImagePath(value: string): boolean {
  return /\.(?:png|jpe?g|gif|svg|webp)(?:[?#].*)?$/i.test(value.trim());
}

function statusForEvent(event: AgentRunEvent, current: OutcomeStatus): OutcomeStatus {
  if (event.eventType === 'run:cancelled' || event.executionStatus === 'interrupted') {
    return 'cancelled';
  }
  if (event.status === 'error' || event.executionStatus === 'failed') return 'error';
  if (event.eventType === 'run:complete' || event.kind === 'complete') return 'complete';
  return current;
}

function asDate(value: Date): Date {
  return value instanceof Date ? value : new Date(value);
}
