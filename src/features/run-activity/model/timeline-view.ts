import type { AgentRunEvent, AgentTurnItemTarget } from '../../../entities/run';
import { redactRunActivityText } from './activity-redaction';

export type TimelineArtifactKind = 'file' | 'review' | 'preview' | 'terminal';

export interface TimelineArtifact {
  id: string;
  kind: TimelineArtifactKind;
  label: string;
  value: string;
  line?: number;
  hunkIndex?: number;
}

export interface TimelineExplorerEvent {
  key: string;
  eventId: string;
  runId?: string;
  stepId?: string;
  order?: number;
  kind: string;
  eventType?: AgentRunEvent['eventType'];
  title: string;
  summary?: string;
  detail?: string;
  status: AgentRunEvent['status'];
  timestamp: Date;
  toolName?: string;
  artifacts: TimelineArtifact[];
}

export interface TimelineExplorerView {
  id: 'timeline';
  events: TimelineExplorerEvent[];
}

export function timelineEventKey(event: AgentRunEvent): string {
  if (event.turnItem?.itemId) return `item:${event.turnItem.itemId}`;
  if (event.stepId) return `step:${event.stepId}`;
  if (event.toolUseId) return `tool:${event.toolUseId}`;
  return `event:${event.id}`;
}

export function buildTimelineView(events: readonly AgentRunEvent[]): TimelineExplorerView {
  const logicalEvents = new Map<
    string,
    {
      event: AgentRunEvent;
      firstIndex: number;
      firstOrder?: number;
      firstTimestamp: number;
    }
  >();
  events.forEach((event, index) => {
    const key = timelineEventKey(event);
    const existing = logicalEvents.get(key);
    logicalEvents.set(key, {
      event,
      firstIndex: existing?.firstIndex ?? index,
      firstOrder: existing ? existing.firstOrder : event.order,
      firstTimestamp: existing ? existing.firstTimestamp : timeValue(event.timestamp),
    });
  });

  const sorted = [...logicalEvents.entries()].sort(([, left], [, right]) => {
    if (left.firstOrder !== undefined && right.firstOrder !== undefined) {
      const byOrder = left.firstOrder - right.firstOrder;
      if (byOrder !== 0) return byOrder;
    }
    const byTimestamp = left.firstTimestamp - right.firstTimestamp;
    if (byTimestamp !== 0) return byTimestamp;
    return left.firstIndex - right.firstIndex;
  });

  return {
    id: 'timeline',
    events: sorted.map(([key, { event }]) => ({
      key,
      eventId: event.id,
      runId: event.runId,
      stepId: event.stepId,
      order: event.order,
      kind: event.kind,
      eventType: event.eventType,
      title: redactRunActivityText(event.title),
      summary: redactedOptional(event.summary ?? event.turnItem?.summary),
      detail: redactedOptional(event.error ?? event.detail ?? event.result),
      status: event.status,
      timestamp: asDate(event.timestamp),
      toolName: event.toolName,
      artifacts: buildTimelineArtifacts(event),
    })),
  };
}

export function resolveTimelineSelection(
  events: readonly AgentRunEvent[],
  selection: { eventId?: string; stepIds?: readonly string[] }
): string | undefined {
  if (selection.eventId) {
    const event = events.find(
      (candidate) =>
        candidate.id === selection.eventId || timelineEventKey(candidate) === selection.eventId
    );
    if (event) return timelineEventKey(event);
  }
  const stepIds = new Set(selection.stepIds?.filter(Boolean));
  if (stepIds.size === 0) return undefined;
  const event = [...events]
    .reverse()
    .find((candidate) => candidate.stepId && stepIds.has(candidate.stepId));
  return event ? timelineEventKey(event) : undefined;
}

function buildTimelineArtifacts(event: AgentRunEvent): TimelineArtifact[] {
  const artifacts: TimelineArtifact[] = [];
  const addTarget = (target: AgentTurnItemTarget, id: string, fallbackLabel: string) => {
    const kind = artifactKindForTarget(target.type);
    if (!kind) return;
    artifacts.push({
      id,
      kind,
      label: redactRunActivityText(target.title || fallbackLabel),
      value: target.value,
    });
  };

  if (event.turnItem?.target) {
    addTarget(
      event.turnItem.target,
      `target:${event.turnItem.target.type}:${event.turnItem.target.value}`,
      event.turnItem.target.value
    );
  }
  event.turnItem?.targets?.forEach((target, index) =>
    addTarget(target, `target:${index}:${target.type}:${target.value}`, target.value)
  );
  event.turnItem?.artifacts?.forEach((artifact) =>
    addTarget(artifact.target, artifact.id, artifact.title)
  );
  event.diffSummary?.files.forEach((file) => {
    artifacts.push({
      id: `diff:${file.path}`,
      kind: 'review',
      label: file.path,
      value: file.path,
    });
  });

  return [...new Map(artifacts.map((artifact) => [artifact.id, artifact])).values()];
}

function artifactKindForTarget(
  type: AgentTurnItemTarget['type']
): TimelineArtifactKind | undefined {
  if (type === 'file') return 'file';
  if (type === 'url' || type === 'preview') return 'preview';
  if (type === 'terminal') return 'terminal';
  if (type === 'changes') return 'review';
  return undefined;
}

function redactedOptional(value: unknown) {
  const redacted = redactRunActivityText(value);
  return redacted || undefined;
}

function asDate(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : new Date(0);
}

function timeValue(value: Date | string) {
  return asDate(value).getTime();
}
