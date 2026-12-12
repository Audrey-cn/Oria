import type { AgentRunEvent, RunState } from '../../../entities/run';
import type {
  RunActiveToolCall,
  RunNarrativeDigest,
  RunNarrativeItem,
  RunPendingApproval,
  RunStatusDigest,
  RunStatusDigestItem,
  RunStatusDigestTone,
} from './types';

interface BuildStatusDigestInput {
  activeToolCall?: RunActiveToolCall | null;
  latestEvent?: AgentRunEvent;
  narrative: RunNarrativeDigest;
  pendingApproval?: RunPendingApproval | null;
  runState: RunState;
}

const MAX_HIGHLIGHTS = 4;

export function buildStatusDigest({
  activeToolCall,
  latestEvent,
  narrative,
  pendingApproval,
  runState,
}: BuildStatusDigestInput): RunStatusDigest {
  if (pendingApproval) {
    return buildPendingApprovalDigest(pendingApproval, runState, narrative);
  }

  const tone = getTone(runState, narrative);
  const current = getCurrentItem(runState, narrative) ?? getActiveToolItem(activeToolCall);
  const attention = getAttentionItem(narrative);
  const outcome = getOutcomeItem(runState, narrative, latestEvent);
  const highlightCandidates = narrative.items
    .filter((item) => item.kind !== 'current')
    .filter((item) => item.status !== 'error')
    .filter((item) => item.id !== outcome?.id)
    .map(narrativeItemToStatusItem);
  const highlights = highlightCandidates.slice(-MAX_HIGHLIGHTS);

  return {
    tone,
    title: digestTitle(tone, current, narrative),
    titleKey: current?.titleKey ?? narrative.titleKey,
    subtitle: digestSubtitle(tone, current, narrative, outcome),
    subtitleKey: current?.summaryKey ?? narrative.summaryKey,
    metric:
      runState.totalCount > 0 ? `${runState.completedCount}/${runState.totalCount}` : undefined,
    current,
    attention,
    highlights,
    outcome,
    hiddenCount:
      narrative.hiddenCount + Math.max(0, highlightCandidates.length - highlights.length),
    hasActivity: runState.steps.length > 0 || Boolean(activeToolCall),
    hasActionRequired: Boolean(attention) || tone === 'error' || tone === 'waiting',
  };
}

function buildPendingApprovalDigest(
  pendingApproval: RunPendingApproval,
  runState: RunState,
  narrative: RunNarrativeDigest
): RunStatusDigest {
  const current: RunStatusDigestItem = {
    id: `approval:${pendingApproval.toolCallId}`,
    kind: 'approval',
    status: 'running',
    title: 'Awaiting approval',
    titleKey: 'approval.waiting',
    summary: approvalSummary(pendingApproval),
    summaryKey: pendingApproval.riskReason ? undefined : 'approval.summary',
    metric: pendingApproval.risk,
    targets: compactInputTargets(pendingApproval.input),
  };

  const highlights = narrative.items
    .filter((item) => item.status !== 'error')
    .slice(-2)
    .map(narrativeItemToStatusItem);

  return {
    tone: 'waiting',
    title: current.title,
    titleKey: current.titleKey,
    subtitle: current.summary,
    subtitleKey: current.summaryKey,
    metric:
      runState.totalCount > 0
        ? `${runState.completedCount}/${runState.totalCount}`
        : pendingApproval.risk,
    current,
    attention: undefined,
    highlights,
    hiddenCount: narrative.hiddenCount,
    hasActivity: true,
    hasActionRequired: true,
  };
}

function getTone(runState: RunState, narrative: RunNarrativeDigest): RunStatusDigestTone {
  if (narrative.hasErrors || runState.status === 'error') return 'error';
  if (runState.status === 'running') return 'running';
  if (runState.status === 'complete') return 'complete';
  return 'idle';
}

function getCurrentItem(
  runState: RunState,
  narrative: RunNarrativeDigest
): RunStatusDigestItem | undefined {
  const narrativeCurrent = narrative.items.find((item) => item.kind === 'current');
  if (narrativeCurrent) return narrativeItemToStatusItem(narrativeCurrent);

  const step = runState.currentStep;
  if (!step) return undefined;

  return {
    id: `current:${step.id}`,
    kind: 'current',
    status: step.status,
    title: step.title,
    titleKey: step.titleKey,
    summary: step.summary || step.detail,
    summaryKey: step.summaryKey,
    diffSummary: step.diffSummary,
  };
}

function getActiveToolItem(
  activeToolCall?: RunActiveToolCall | null
): RunStatusDigestItem | undefined {
  if (!activeToolCall) return undefined;

  return {
    id: `active-tool:${activeToolCall.toolName}`,
    kind: 'tool',
    status: 'running',
    title: 'Running tool',
    titleKey: 'tool.generic.running',
    summary: activeToolCall.toolName,
    targets: compactInputTargets(activeToolCall.input),
  };
}

function getAttentionItem(narrative: RunNarrativeDigest): RunStatusDigestItem | undefined {
  const errorItem = narrative.items.find(
    (item) => item.status === 'error' || item.kind === 'error'
  );
  if (!errorItem) return undefined;
  return {
    ...narrativeItemToStatusItem(errorItem),
    kind: 'attention',
  };
}

function getOutcomeItem(
  runState: RunState,
  narrative: RunNarrativeDigest,
  latestEvent?: AgentRunEvent
): RunStatusDigestItem | undefined {
  if (runState.status !== 'complete' && runState.status !== 'error') return undefined;

  const summary =
    narrative.summary || latestEvent?.summary || latestEvent?.detail || latestEvent?.error;
  if (!summary && runState.totalCount === 0) return undefined;

  // Find the latest diffSummary from run steps
  const diffStep = [...runState.steps].reverse().find((step) => step.diffSummary);
  const diffSummary = diffStep?.diffSummary;

  // Build a metric string from diff stats when available
  let metric: string | undefined;
  if (diffSummary?.hasChanges) {
    metric = `+${diffSummary.additions}/-${diffSummary.deletions}`;
  } else if (runState.totalCount > 0) {
    metric = `${runState.completedCount}/${runState.totalCount}`;
  }

  return {
    id: `outcome:${runState.id}`,
    kind: 'outcome',
    status: runState.status === 'error' ? 'error' : 'complete',
    title: runState.status === 'error' ? 'Needs attention' : 'Task complete',
    titleKey: runState.status === 'error' ? 'narrative.error' : 'narrative.complete',
    summary,
    metric,
    diffSummary,
  };
}

function digestTitle(
  tone: RunStatusDigestTone,
  current: RunStatusDigestItem | undefined,
  narrative: RunNarrativeDigest
) {
  if (tone === 'running' && current?.title) return current.title;
  return narrative.title;
}

function digestSubtitle(
  tone: RunStatusDigestTone,
  current: RunStatusDigestItem | undefined,
  narrative: RunNarrativeDigest,
  outcome: RunStatusDigestItem | undefined
) {
  if (tone === 'running') return current?.summary || narrative.summary;
  return outcome?.summary || narrative.summary || current?.summary;
}

function narrativeItemToStatusItem(item: RunNarrativeItem): RunStatusDigestItem {
  return {
    id: item.id,
    kind: item.kind,
    status: item.status,
    title: item.title,
    titleKey: item.titleKey,
    summary: item.summary,
    summaryKey: item.summaryKey,
    count: item.count,
    targets: item.targets,
    diffSummary: item.diffSummary,
  };
}

function approvalSummary(pendingApproval: RunPendingApproval): string {
  if (pendingApproval.riskReason?.trim()) return pendingApproval.riskReason.trim();
  const target = compactInputTargets(pendingApproval.input)[0];
  return target ? `${pendingApproval.toolName}: ${target}` : pendingApproval.toolName;
}

function compactInputTargets(input: unknown): string[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [];
  const record = input as Record<string, unknown>;
  const keys = [
    'filePath',
    'relativePath',
    'path',
    'rootPath',
    'command',
    'query',
    'pattern',
    'url',
  ];
  return keys
    .map((key) => record[key])
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.replace(/\s+/g, ' ').trim())
    .slice(0, 3);
}
