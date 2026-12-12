import type { AgentRunEvent, AgentTurnItem } from '../../../entities/run';
import type { TurnItem, TurnItemStatus } from './turnItemTypes';

type TaskPlanTurnItemPayload = AgentTurnItem & {
  steps?: { id?: string; title?: string; status?: string }[];
};

type ToolTurnItemPayload = AgentTurnItem & {
  risk?: 'safe' | 'cautious' | 'dangerous' | 'blocked';
};

type ArtifactTurnItemPayload = AgentTurnItem & {
  artifactType?: 'file' | 'url' | 'terminal' | 'changes' | 'preview' | 'text';
  value?: string;
};

type AgentRunEventWithSource = AgentRunEvent & {
  source?: string;
};

export function runEventToTurnItem(event: AgentRunEvent): TurnItem | null {
  const base = {
    id: event.id,
    sessionId: event.sessionId,
    runId: event.runId,
    stepId: event.stepId,
    timestamp: event.timestamp instanceof Date ? event.timestamp : new Date(event.timestamp),
    title: event.title ?? '',
    status: mapStatus(event.status),
  };

  const kind = event.kind;
  const turnItem = event.turnItem;

  if (kind === 'plan' || turnItem?.type === 'task-plan') {
    const steps = (event.turnItem as TaskPlanTurnItemPayload | undefined)?.steps ?? [];
    return {
      ...base,
      type: 'task-plan',
      steps: steps.map((s: { id?: string; title?: string; status?: string }) => ({
        id: s.id ?? `step-${Date.now()}`,
        title: s.title ?? '',
        status: mapStatus(s.status),
      })),
      completedCount: steps.filter((s: { status?: string }) => s.status === 'complete').length,
      totalCount: steps.length,
    };
  }

  if (kind === 'command' || turnItem?.type === 'command') {
    return {
      ...base,
      type: 'command',
      command: event.detail ?? event.title ?? '',
      output: event.result ?? undefined,
      exitCode: event.error ? 1 : undefined,
      targets: event.turnItem?.targets ?? undefined,
    };
  }

  if (kind === 'diff' || kind === 'patch' || turnItem?.type === 'patch') {
    const diffFile = event.diffSummary?.files?.[0];
    return {
      ...base,
      type: 'patch',
      filePath: diffFile?.path ?? event.title ?? '',
      diff: event.detail ?? undefined,
      additions: diffFile?.additions,
      deletions: diffFile?.deletions,
    };
  }

  if (kind === 'tool' || turnItem?.type === 'tool') {
    return {
      ...base,
      type: 'tool',
      toolName: event.toolName ?? event.title ?? '',
      input: event.input ?? undefined,
      result: event.result ?? undefined,
      risk: (event.turnItem as ToolTurnItemPayload | undefined)?.risk ?? undefined,
    };
  }

  if (turnItem?.type === 'artifact' && kind !== 'command') {
    const artifactTurnItem = turnItem as ArtifactTurnItemPayload;
    return {
      ...base,
      type: 'artifact',
      artifactType: artifactTurnItem.artifactType ?? 'file',
      value: artifactTurnItem.value ?? event.result ?? '',
      summary: turnItem.summary ?? undefined,
    };
  }

  if (kind === 'error') {
    return {
      ...base,
      type: 'tool',
      toolName: event.title ?? 'error',
      result: event.error ?? '',
      status: 'error' as TurnItemStatus,
    };
  }

  if (kind === 'summary' || kind === 'reasoning') {
    return {
      ...base,
      type: 'reasoning-summary',
      summary: event.detail ?? event.result ?? event.title ?? '',
    };
  }

  if (kind === 'complete' || kind === 'outcome') {
    return {
      ...base,
      type: 'outcome',
      content: event.detail ?? event.result ?? event.title ?? '',
      changedFiles: event.diffSummary?.files?.map((f) => ({
        path: f.path,
        kind: f.kind,
        additions: f.additions,
        deletions: f.deletions,
      })),
      hasErrors: event.status === 'error',
    };
  }

  return {
    ...base,
    type: 'assistant-message',
    delta: event.detail ?? undefined,
    accumulated: event.result ?? undefined,
    source: (event as AgentRunEventWithSource).source,
  };
}

function mapStatus(status: string | undefined): TurnItemStatus {
  switch (status) {
    case 'running':
    case 'pending':
      return 'running';
    case 'complete':
    case 'success':
      return 'complete';
    case 'error':
    case 'failed':
      return 'error';
    default:
      return 'pending';
  }
}
