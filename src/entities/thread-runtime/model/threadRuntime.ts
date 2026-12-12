import type {
  RendererCapabilityEntry,
  RendererCapabilityId,
  RendererCapabilitySnapshot,
  RendererSubagentStatus,
  RendererThreadSnapshot,
} from './types';

export type { RendererCapabilitySnapshot, RendererThreadSnapshot } from './types';

export type ThreadRuntimeProjection =
  'idle' | 'queued' | 'running' | 'needs-input' | 'needs-approval' | 'failed' | 'completed';

export interface ThreadUISubagentSummary {
  total: number;
  queued: number;
  running: number;
  needsAttention: number;
  finished: number;
}

export interface CapabilityUIState extends RendererCapabilityEntry {
  enabled: boolean;
}

export interface ThreadGoalUIState {
  threadId: string;
  objective: string;
  status: NonNullable<RendererThreadSnapshot['goal']>['status'] extends infer T
    ? Exclude<T, undefined>
    : never;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export interface ThreadUIState {
  taskStatus: ThreadRuntimeProjection;
  latestTurnInterrupted: boolean;
  subagents: ThreadUISubagentSummary;
  capabilities: Partial<Record<RendererCapabilityId, CapabilityUIState>>;
}

const STATUS_PRIORITY: Record<ThreadRuntimeProjection, number> = {
  'needs-approval': 6,
  'needs-input': 5,
  failed: 4,
  running: 3,
  queued: 2,
  completed: 1,
  idle: 0,
};

function highestStatus(statuses: readonly ThreadRuntimeProjection[]): ThreadRuntimeProjection {
  return statuses.reduce<ThreadRuntimeProjection>(
    (highest, status) => (STATUS_PRIORITY[status] > STATUS_PRIORITY[highest] ? status : highest),
    'idle'
  );
}

function projectThreadStatus(snapshot?: RendererThreadSnapshot): ThreadRuntimeProjection {
  if (!snapshot) return 'idle';
  if (snapshot.status.type === 'systemError') return 'failed';
  if (snapshot.status.type === 'active') {
    if (snapshot.status.activeFlags.includes('waitingOnApproval')) return 'needs-approval';
    if (snapshot.status.activeFlags.includes('waitingOnUserInput')) return 'needs-input';
    return 'running';
  }
  if (snapshot.latestTurn?.status === 'failed') return 'failed';
  if (snapshot.latestTurn?.status === 'inProgress') return 'queued';
  if (
    snapshot.latestTurn?.status === 'completed' ||
    snapshot.latestTurn?.status === 'interrupted'
  ) {
    return 'completed';
  }
  return 'idle';
}

function summarizeSubagents(statuses: readonly RendererSubagentStatus[]): ThreadUISubagentSummary {
  return statuses.reduce<ThreadUISubagentSummary>(
    (summary, status) => {
      summary.total += 1;
      if (status === 'pending') summary.queued += 1;
      else if (status === 'running') summary.running += 1;
      else if (status === 'error' || status === 'timeout') summary.needsAttention += 1;
      else summary.finished += 1;
      return summary;
    },
    { total: 0, queued: 0, running: 0, needsAttention: 0, finished: 0 }
  );
}

function projectSubagentStatus(summary: ThreadUISubagentSummary): ThreadRuntimeProjection {
  if (summary.needsAttention > 0) return 'failed';
  if (summary.running > 0) return 'running';
  if (summary.queued > 0) return 'queued';
  if (summary.finished > 0) return 'completed';
  return 'idle';
}

export function selectThreadUIState(
  snapshot?: RendererThreadSnapshot,
  capabilitySnapshot?: RendererCapabilitySnapshot
): ThreadUIState {
  const subagents = summarizeSubagents(
    snapshot?.subagents.map((subagent) => subagent.status) ?? []
  );
  const capabilities = Object.fromEntries(
    (capabilitySnapshot?.entries ?? []).map((entry) => [
      entry.id,
      { ...entry, enabled: entry.availability !== 'unavailable' },
    ])
  ) as ThreadUIState['capabilities'];

  return {
    taskStatus: highestStatus([projectThreadStatus(snapshot), projectSubagentStatus(subagents)]),
    latestTurnInterrupted: snapshot?.latestTurn?.status === 'interrupted',
    subagents,
    capabilities,
  };
}

export function selectThreadGoal(snapshot?: RendererThreadSnapshot): ThreadGoalUIState | null {
  if (!snapshot?.goal) return null;
  const createdAt = snapshot.goal.createdAt
    ? Date.parse(snapshot.goal.createdAt)
    : Date.parse(snapshot.updatedAt);
  const updatedAt = snapshot.goal.updatedAt
    ? Date.parse(snapshot.goal.updatedAt)
    : Date.parse(snapshot.updatedAt);
  return {
    threadId: snapshot.id,
    objective: snapshot.goal.objective,
    status: snapshot.goal.status ?? 'active',
    tokenBudget: snapshot.goal.tokenBudget ?? null,
    tokensUsed: snapshot.goal.tokensUsed,
    timeUsedSeconds: snapshot.goal.timeUsedSeconds,
    createdAt,
    updatedAt,
  };
}

export function canUseCapabilityAction(
  capability: RendererCapabilityEntry | undefined,
  action: string
): boolean {
  return Boolean(
    capability &&
    capability.availability !== 'unavailable' &&
    capability.supportedActions.includes(action)
  );
}

export interface CapabilityActionAccess {
  status: 'loading' | 'ready' | 'stale' | 'error' | 'unavailable';
  enabled: boolean;
  summary?: string;
}

export function resolveCapabilityActionAccess(
  snapshot: RendererCapabilitySnapshot | undefined,
  readStatus: 'loading' | 'ready' | 'stale' | 'error' | 'unavailable',
  capabilityId: RendererCapabilityId,
  action: string
): CapabilityActionAccess {
  const capability = snapshot?.entries.find((entry) => entry.id === capabilityId);
  if (!capability) {
    return {
      status:
        readStatus === 'loading' ? 'loading' : readStatus === 'error' ? 'error' : 'unavailable',
      enabled: false,
    };
  }
  if (!canUseCapabilityAction(capability, action)) {
    return { status: 'unavailable', enabled: false, summary: capability.summary };
  }
  return {
    status: readStatus === 'stale' ? 'stale' : 'ready',
    enabled: true,
    summary: capability.summary,
  };
}

export function projectThreadRuntimeStatus(
  snapshot: RendererThreadSnapshot
): ThreadRuntimeProjection {
  return selectThreadUIState(snapshot).taskStatus;
}
