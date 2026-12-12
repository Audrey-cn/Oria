import type {
  AgentRunEvent,
  AgentTurnArtifact,
  AgentTurnItem,
  AgentTurnItemTarget,
  DiffSummary,
  RunBlockStatus,
  RunState,
} from '../../../entities/run';
import type {
  RunNarrativeDigest,
  RunOutcomeArtifactView,
  RunPatchFileView,
  RunThreadItemView,
  RunThreadView,
  RunViewAction,
  RunViewEmphasis,
} from './types';
import { compactHumanRunSummary, formatRunDiffSummary } from './runActivityText';

const MAX_VISIBLE_TURN_ITEMS = 8;

interface TurnItemAccumulator {
  itemId: string;
  type: AgentTurnItem['type'];
  firstEventId: string;
  firstTimestamp: Date;
  /** Earliest backend `order` seen for this item; primary sort key. */
  order?: number;
  updatedAt: Date;
  stepIds: string[];
  status: RunBlockStatus;
  title: string;
  summary?: string;
  content?: string;
  output?: string;
  targets: AgentTurnItemTarget[];
  artifacts: AgentTurnArtifact[];
  diffSummary?: DiffSummary;
  input?: Record<string, unknown>;
  error?: string;
  toolUseId?: string;
  toolName?: string;
}

export function buildRunThreadViewFromTurnItems(
  events: AgentRunEvent[],
  runState: RunState,
  narrative: RunNarrativeDigest
): RunThreadView | undefined {
  const items = collectTurnItems(events);
  if (items.length === 0) return undefined;

  const displayItems = items
    .filter((item) => item.type !== 'task-plan' && item.type !== 'outcome')
    .map(turnItemToThreadItem)
    .filter((item): item is RunThreadItemView => Boolean(item));
  const visibleItems = selectVisibleDisplayItems(displayItems, MAX_VISIBLE_TURN_ITEMS);
  const outcome = buildOutcomeFromTurnItems(items, runState);

  if (visibleItems.length === 0 && !outcome) return undefined;

  return {
    id: runState.id,
    status: runState.status,
    title: narrative.title,
    titleKey: narrative.titleKey,
    summary: narrative.summary,
    summaryKey: narrative.summaryKey,
    completedCount: runState.completedCount,
    totalCount: runState.totalCount,
    hiddenCount: Math.max(0, displayItems.length - visibleItems.length) + narrative.hiddenCount,
    hasActivity: true,
    hasChanges: displayItems.some((item) => Boolean(item.diffSummary?.hasChanges)),
    hasErrors: runState.failedCount > 0 || displayItems.some((item) => item.status === 'error'),
    items: visibleItems,
    outcome,
  };
}

function selectVisibleDisplayItems(
  items: RunThreadItemView[],
  maxItems: number
): RunThreadItemView[] {
  if (items.length <= maxItems) return items;

  const latestItems = items.slice(-maxItems);
  const responseAnchor = items.find((item) => item.kind === 'model' || item.kind === 'fallback');
  if (!responseAnchor || latestItems.some((item) => item.id === responseAnchor.id)) {
    return latestItems;
  }

  const keptLatestItems = latestItems
    .filter((item) => item.id !== responseAnchor.id)
    .slice(-(maxItems - 1));
  const merged = [responseAnchor, ...keptLatestItems];
  return merged.sort((left, right) => items.indexOf(left) - items.indexOf(right));
}

function collectTurnItems(events: AgentRunEvent[]): TurnItemAccumulator[] {
  const items = new Map<string, TurnItemAccumulator>();

  for (const event of events) {
    const payload = event.turnItem;
    if (!payload) continue;

    const previous = items.get(payload.itemId);
    const status = normalizeTurnItemStatus(payload, event);
    const next: TurnItemAccumulator = previous ?? {
      itemId: payload.itemId,
      type: payload.type,
      firstEventId: event.id,
      firstTimestamp: event.timestamp,
      updatedAt: event.timestamp,
      stepIds: [],
      status,
      title: payload.title || event.title,
      targets: [],
      artifacts: [],
    };

    next.type = payload.type;
    next.status = mergeStatus(next.status, status);
    if (typeof event.order === 'number') {
      next.order = next.order === undefined ? event.order : Math.min(next.order, event.order);
    }
    next.updatedAt = event.timestamp;
    next.title = payload.title || next.title || event.title;
    next.summary = payload.summary || event.summary || next.summary;
    next.input = event.input || next.input;
    next.error = event.error || next.error;
    next.toolUseId = event.toolUseId || next.toolUseId;
    next.toolName = event.toolName || next.toolName;
    next.content = mergeText(next.content, payload.content, payload.contentDelta);
    next.output = mergeText(next.output, payload.output, payload.outputDelta || event.result);
    next.diffSummary = payload.diffSummary || event.diffSummary || next.diffSummary;
    next.targets = mergeTargets(next.targets, payload.target, payload.targets);
    next.artifacts = mergeArtifacts(next.artifacts, payload.artifacts);
    if (event.stepId && !next.stepIds.includes(event.stepId)) next.stepIds.push(event.stepId);

    items.set(payload.itemId, next);
  }

  return Array.from(items.values()).sort((left, right) => {
    if (left.order !== undefined && right.order !== undefined && left.order !== right.order) {
      return left.order - right.order;
    }
    return (left.firstTimestamp.getTime() || 0) - (right.firstTimestamp.getTime() || 0);
  });
}

function normalizeTurnItemStatus(payload: AgentTurnItem, event: AgentRunEvent): RunBlockStatus {
  if (payload.status === 'pending') return 'pending';
  if (payload.status === 'running' || payload.status === 'complete' || payload.status === 'error') {
    return payload.status;
  }
  if (payload.phase === 'start' || payload.phase === 'delta' || payload.phase === 'update') {
    return 'running';
  }
  if (payload.phase === 'complete') return 'complete';
  if (payload.phase === 'error') return 'error';
  return event.status;
}

function mergeStatus(previous: RunBlockStatus, incoming: RunBlockStatus): RunBlockStatus {
  if (incoming === 'error') return 'error';
  if (previous === 'error') return 'error';
  if (incoming === 'complete') return 'complete';
  if (previous === 'complete' && incoming === 'running') return 'complete';
  if (incoming === 'running') return 'running';
  return previous;
}

function mergeText(previous?: string, full?: string, delta?: string): string | undefined {
  if (full !== undefined) return full;
  if (delta === undefined) return previous;
  return `${previous ?? ''}${delta}`;
}

function mergeTargets(
  previous: AgentTurnItemTarget[],
  target?: AgentTurnItemTarget,
  targets?: AgentTurnItemTarget[]
): AgentTurnItemTarget[] {
  const result = [...previous];
  for (const item of [target, ...(targets ?? [])]) {
    if (!item) continue;
    if (result.some((existing) => targetKey(existing) === targetKey(item))) continue;
    result.push(item);
  }
  return result.slice(0, 6);
}

function mergeArtifacts(
  previous: AgentTurnArtifact[],
  artifacts?: AgentTurnArtifact[]
): AgentTurnArtifact[] {
  if (!artifacts?.length) return previous;
  const result = [...previous];
  for (const artifact of artifacts) {
    const index = result.findIndex((item) => item.id === artifact.id);
    if (index >= 0) {
      result[index] = artifact;
      continue;
    }
    result.push(artifact);
  }
  return result;
}

function turnItemToThreadItem(item: TurnItemAccumulator): RunThreadItemView | undefined {
  const kind = mapTurnItemKind(item);
  if (!kind) return undefined;
  const isActive = item.status === 'running';
  const isError = item.status === 'error';
  const targetValues = item.targets.map((target) => target.title || target.value).slice(0, 4);

  return {
    id: `turn-item:${item.itemId}`,
    kind,
    status: item.status,
    title: item.title,
    summary: summarizeTurnItem(item),
    targets: targetValues.length ? targetValues : undefined,
    action: actionForTurnItem(item, kind),
    diffSummary: item.diffSummary,
    patchFiles: diffSummaryToPatchFiles(item.diffSummary),
    input: item.input,
    output: item.output,
    error: item.error,
    toolUseId: item.toolUseId,
    toolName: item.toolName,
    defaultExpanded: isActive || isError,
    emphasis: emphasisForStatus(item.status),
    stepIds: item.stepIds.length ? item.stepIds : [item.itemId],
  };
}

function mapTurnItemKind(item: TurnItemAccumulator): RunThreadItemView['kind'] | undefined {
  switch (item.type) {
    case 'assistant-message':
      return 'model';
    case 'reasoning':
      return 'summary';
    case 'command':
      return 'command';
    case 'patch':
      return 'patch';
    case 'tool':
      return 'tool';
    case 'approval':
      return 'approval';
    case 'artifact':
      return item.diffSummary?.hasChanges ? 'patch' : 'summary';
    default:
      return undefined;
  }
}

function summarizeTurnItem(item: TurnItemAccumulator): string | undefined {
  if (item.diffSummary?.hasChanges) return formatRunDiffSummary(item.diffSummary, 'en');
  if (item.summary) return compactHumanRunSummary(item.summary) ?? item.summary;
  if (item.output) return compactHumanRunSummary(item.output) ?? item.output.slice(0, 140);
  if (item.content && item.type !== 'assistant-message') return item.content.slice(0, 140);
  if (item.targets[0]) return item.targets[0].title || item.targets[0].value;
  return undefined;
}

function actionForTurnItem(
  item: TurnItemAccumulator,
  kind: RunThreadItemView['kind']
): RunViewAction {
  if (kind === 'patch' || item.diffSummary?.hasChanges) return 'changes';
  if (kind === 'command') return 'terminal';
  if (item.targets.some((target) => target.type === 'url' || target.type === 'preview')) {
    return 'preview';
  }
  return 'progress';
}

function emphasisForStatus(status: RunBlockStatus): RunViewEmphasis {
  if (status === 'running') return 'active';
  if (status === 'error') return 'attention';
  return 'normal';
}

function buildOutcomeFromTurnItems(
  items: TurnItemAccumulator[],
  runState: RunState
): RunThreadView['outcome'] {
  if (runState.status === 'idle' || runState.status === 'running') return undefined;

  const explicitOutcome = [...items].reverse().find((item) => item.type === 'outcome');
  const latestDiff = [...items].reverse().find((item) => item.diffSummary)?.diffSummary;
  const hasErrors = runState.failedCount > 0 || items.some((item) => item.status === 'error');

  return {
    id: `outcome:${runState.id}`,
    status: runState.status,
    title: explicitOutcome?.title || (hasErrors ? 'Task needs attention' : 'Task complete'),
    titleKey: hasErrors ? 'narrative.error' : 'narrative.complete',
    summary:
      explicitOutcome?.summary ||
      (latestDiff?.hasChanges
        ? formatRunDiffSummary(latestDiff, 'en')
        : `${runState.completedCount} ${runState.completedCount === 1 ? 'step' : 'steps'} completed.`),
    diffSummary: latestDiff,
    changedFiles: diffSummaryToPatchFiles(latestDiff) ?? [],
    artifacts: buildOutcomeArtifacts(items, latestDiff),
    hasErrors,
  };
}

function buildOutcomeArtifacts(
  items: TurnItemAccumulator[],
  latestDiff?: DiffSummary
): RunOutcomeArtifactView[] {
  const changedPaths = new Set((latestDiff?.files ?? []).map((file) => file.path));
  const artifacts: RunOutcomeArtifactView[] = [];
  const seen = new Set<string>();
  const addArtifact = (artifact: RunOutcomeArtifactView | undefined) => {
    if (!artifact) return;
    const key = `${artifact.type}:${artifact.value}`;
    if (seen.has(key)) return;
    seen.add(key);
    artifacts.push(artifact);
  };

  items.forEach((item) => {
    item.artifacts.forEach((artifact) => {
      addArtifact(
        targetToOutcomeArtifact(
          artifact.target,
          `artifact:${artifact.id}`,
          artifact.title,
          artifact.summary,
          changedPaths
        )
      );
    });

    item.targets.forEach((target) => {
      addArtifact(
        targetToOutcomeArtifact(
          target,
          `target:${targetKey(target)}`,
          target.title,
          undefined,
          changedPaths
        )
      );
    });
  });

  return artifacts.slice(0, 8);
}

function targetToOutcomeArtifact(
  target: AgentTurnItemTarget,
  id: string,
  title: string | undefined,
  summary: string | undefined,
  changedPaths: Set<string>
): RunOutcomeArtifactView | undefined {
  if (target.type === 'text' || target.type === 'progress') return undefined;
  if (target.type === 'file' && changedPaths.has(target.value)) return undefined;
  if (!target.value.trim()) return undefined;

  return {
    id,
    type: target.type,
    title: title || target.title || target.value,
    value: target.value,
    summary,
  };
}

function diffSummaryToPatchFiles(diffSummary?: DiffSummary): RunPatchFileView[] | undefined {
  if (!diffSummary?.files.length) return undefined;
  return diffSummary.files.map((file) => ({
    path: file.path,
    kind: file.kind,
    additions: file.additions,
    deletions: file.deletions,
    status: file.reviewStatus ?? 'pending',
  }));
}

function targetKey(target: AgentTurnItemTarget): string {
  return `${target.type}:${target.value}`;
}
