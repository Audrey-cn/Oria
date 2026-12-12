import type {
  AgentActiveRunDiagnostics,
  AgentRunContextPack,
  AgentRunTokenUsage,
} from '../agent-bridge/types';
import type { ChatSessionDB, RunEventDB, SubAgentTaskDB } from '../../services/database-types';
import type { DurableThreadState } from '../thread-state/service';
import type { OriaCoreTurnErrorCategory } from '../oria-engine/types';
import {
  APP_PROTOCOL_VERSION,
  type ContextUsageSnapshot,
  type ModelRuntimeProfile,
  type ThreadSnapshot,
  type TurnSnapshot,
} from './types';

export interface PendingApprovalReference {
  id: string;
  sessionId: string;
}

/**
 * Narrow contract used by `deriveThreadSnapshot` to surface stale pending
 * approvals when a turn reaches a terminal state. Implementations are
 * expected to be best-effort: errors thrown by either operation must not
 * propagate (the snapshot projection itself must always succeed).
 */
export interface ApprovalCleanupPort {
  /** Clear every pending approval owned by `sessionId`. Returns the count. */
  clearAllForSession(sessionId: string): number;
}

/**
 * Best-effort sink for the `approval.cleanup` audit event. The payload
 * shape mirrors what would otherwise be persisted into the run-event
 * journal — the implementation decides whether to forward it to a real
 * database, an in-memory mock, or drop it.
 */
export type ApprovalCleanupAuditSink = (record: {
  sessionId: string;
  turnId?: string;
  turnStatus: TurnSnapshot['status'];
  clearedCount: number;
  clearedToolCallIds: string[];
  reason: 'turn.completed' | 'turn.failed' | 'turn.error' | 'turn.interrupted';
}) => void;

export interface ThreadSnapshotInput {
  session: ChatSessionDB;
  runtimeEvents: RunEventDB[];
  runEvents?: RunEventDB[];
  activeRun?: Pick<
    AgentActiveRunDiagnostics,
    'runId' | 'sessionId' | 'startedAt' | 'status' | 'recovered'
  >;
  pendingApprovals: PendingApprovalReference[];
  subagents: SubAgentTaskDB[];
  model?: ModelRuntimeProfile;
  contextPack?: AgentRunContextPack;
  threadState?: DurableThreadState;
  /**
   * Optional port that exposes session-scoped approval cleanup. When
   * supplied together with `approvalCleanupAuditSink`, the projection will
   * clear dangling pending approvals whenever the latest persisted turn
   * reaches a terminal state (`completed` / `interrupted` / `failed`).
   */
  approvalCleanupPort?: ApprovalCleanupPort;
  /**
   * Optional best-effort sink for the `approval.cleanup` audit event.
   * Only consulted when an actual cleanup happens.
   */
  approvalCleanupAuditSink?: ApprovalCleanupAuditSink;
}

interface ThreadRunEvidence {
  runId?: string;
  contextPack?: AgentRunContextPack;
  tokenUsage?: AgentRunTokenUsage;
  measuredAt?: string;
}

type DisplayRunEvent = {
  runId?: string;
  timestamp?: string;
  contextPack?: AgentRunContextPack;
  tokenUsage?: AgentRunTokenUsage;
};

export function extractThreadRunEvidence(events: RunEventDB[] = []): ThreadRunEvidence {
  let context: ThreadRunEvidence = {};
  const usageByRun = new Map<string, ThreadRunEvidence>();
  for (const record of events) {
    let event: DisplayRunEvent;
    try {
      event = JSON.parse(record.event_json) as DisplayRunEvent;
    } catch {
      continue;
    }
    if (!event || typeof event !== 'object') continue;
    const measuredAt = event.timestamp ?? record.timestamp;
    if (event.contextPack) {
      context = {
        runId: event.runId,
        contextPack: event.contextPack,
        measuredAt: event.contextPack.createdAt ?? measuredAt,
      };
    }
    if (event.tokenUsage) {
      const usage = {
        runId: event.runId,
        tokenUsage: event.tokenUsage,
        measuredAt,
      };
      if (event.runId) usageByRun.set(event.runId, usage);
      if (!context.contextPack || !context.runId || context.runId === event.runId) {
        context = { ...context, ...usage, contextPack: context.contextPack };
      }
    }
  }
  const matchingUsage = context.runId ? usageByRun.get(context.runId) : undefined;
  return matchingUsage
    ? { ...context, tokenUsage: matchingUsage.tokenUsage, measuredAt: matchingUsage.measuredAt }
    : context;
}

type RuntimeTurnEvent = {
  type?: string;
  turnId?: string;
  at?: string;
  stopReason?: string;
  error?: string | { message?: string };
};

function parseRuntimeEvent(record: RunEventDB): RuntimeTurnEvent | undefined {
  try {
    const parsed = JSON.parse(record.event_json) as RuntimeTurnEvent;
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function turnStatusForStopReason(stopReason: string | undefined): TurnSnapshot['status'] {
  if (!stopReason || stopReason === 'stop') return 'completed';
  if (stopReason === 'aborted' || stopReason === 'interrupted') return 'interrupted';
  return 'failed';
}

/**
 * Bucket a free-text `turn.error` payload into a {@link OriaCoreTurnErrorCategory}.
 *
 * Order matters: more specific categories are checked first. `rate-limit` is
 * checked before `network` so that HTTP 429 / "too many requests" never leaks
 * into the generic network bucket. `auth` similarly wins over `network` for
 * 401/403. `context-window` is checked before `provider` because "context
 * window exceeded" is emitted by the provider but is its own actionable
 * bucket — it triggers compaction, not a fallback model.
 *
 * Each branch uses a case-insensitive substring/regex test against the
 * lowercased payload. If nothing matches, the call falls back to `'other'`
 * so downstream consumers always have a stable category.
 */
export function classifyTurnError(raw: string): OriaCoreTurnErrorCategory {
  const text = raw.toLowerCase();
  if (/context[\s_-]*window|token[\s_-]*exceed/.test(text)) return 'context-window';
  if (/rate[\s_-]*limit|429|too[\s_-]*many/.test(text)) return 'rate-limit';
  if (/auth|unauthorized|401|403/.test(text)) return 'auth';
  if (/network|connection|timeout/.test(text)) return 'network';
  if (/sandbox/.test(text)) return 'sandbox';
  if (/provider|model[\s_-]*error/.test(text)) return 'provider';
  return 'other';
}

function latestPersistedTurn(events: RunEventDB[]): TurnSnapshot | undefined {
  const turns = new Map<string, TurnSnapshot>();
  const chronological = [...events].sort((left, right) => {
    const leftEvent = parseRuntimeEvent(left);
    const rightEvent = parseRuntimeEvent(right);
    const leftTime = Date.parse(leftEvent?.at ?? left.timestamp);
    const rightTime = Date.parse(rightEvent?.at ?? right.timestamp);
    if (leftTime !== rightTime) return leftTime - rightTime;
    return left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id);
  });
  for (const record of chronological) {
    const event = parseRuntimeEvent(record);
    if (!event?.turnId) continue;
    const existing = turns.get(event.turnId) ?? {
      id: event.turnId,
      status: 'inProgress' as const,
    };
    if (event.type === 'turn.start' || event.type === 'turn.started') {
      turns.set(event.turnId, {
        ...existing,
        status: 'inProgress',
        startedAt: event.at ?? record.timestamp,
      });
      continue;
    }
    if (event.type === 'turn.completed') {
      const status = turnStatusForStopReason(event.stopReason);
      if (status === 'failed' && event.stopReason) {
        turns.set(event.turnId, {
          ...existing,
          status,
          completedAt: event.at ?? record.timestamp,
          error: event.stopReason,
          errorCategory: classifyTurnError(event.stopReason),
        });
      } else {
        turns.set(event.turnId, {
          ...existing,
          status,
          completedAt: event.at ?? record.timestamp,
        });
      }
      continue;
    }
    if (event.type === 'turn.failed' || event.type === 'turn.error') {
      const errorMessage = typeof event.error === 'string' ? event.error : event.error?.message;
      turns.set(event.turnId, {
        ...existing,
        status: 'failed',
        completedAt: event.at ?? record.timestamp,
        ...(errorMessage !== undefined
          ? {
              error: errorMessage,
              errorCategory: classifyTurnError(errorMessage),
            }
          : {}),
      });
    }
  }
  return Array.from(turns.values()).at(-1);
}

function cleanupReasonForTurn(
  status: TurnSnapshot['status'] | undefined
): 'turn.completed' | 'turn.failed' | 'turn.error' | 'turn.interrupted' | undefined {
  switch (status) {
    case 'completed':
      return 'turn.completed';
    case 'failed':
      return 'turn.failed';
    case 'interrupted':
      return 'turn.interrupted';
    case 'inProgress':
    case undefined:
      return undefined;
    default:
      return undefined;
  }
}

function contextUsage(
  model: ModelRuntimeProfile | undefined,
  evidence: ThreadRunEvidence,
  isActive: boolean
): ContextUsageSnapshot | undefined {
  const contextPack = evidence.contextPack;
  const tokenUsage = evidence.tokenUsage;
  if (!model && !contextPack) return undefined;
  const contextWindowTokens =
    tokenUsage?.modelContextWindow ??
    model?.contextWindowTokens ??
    contextPack?.model?.contextWindowTokens ??
    contextPack?.budget.budgetTokens ??
    0;
  const budgetTokens = model?.budgetTokens ?? contextPack?.budget.budgetTokens ?? 0;
  const estimatedTokens = tokenUsage?.totalTokens ?? contextPack?.budget.estimatedTokens ?? 0;
  return {
    estimatedTokens,
    budgetTokens,
    contextWindowTokens,
    remainingTokens: Math.max(0, budgetTokens - estimatedTokens),
    usageRatio: budgetTokens > 0 ? Math.min(1, estimatedTokens / budgetTokens) : 0,
    source: isActive ? 'live' : 'history',
    measurement: tokenUsage ? 'provider-reported' : 'estimated',
    ...(evidence.measuredAt ? { measuredAt: evidence.measuredAt } : {}),
    ...(tokenUsage
      ? {
          inputTokens: tokenUsage.inputTokens,
          outputTokens: tokenUsage.outputTokens,
          cachedInputTokens: tokenUsage.cachedInputTokens,
          cacheWriteInputTokens: tokenUsage.cacheWriteInputTokens,
        }
      : {}),
  };
}

function evidenceModel(
  evidence: ThreadRunEvidence,
  fallback: ModelRuntimeProfile | undefined,
  activeRunId?: string
): ModelRuntimeProfile | undefined {
  const runModel = evidence.contextPack?.model;
  if (activeRunId && fallback) {
    const sameRun = evidence.runId === activeRunId;
    const sameModel =
      !runModel ||
      (runModel.providerId === fallback.providerId && runModel.modelId === fallback.modelId);
    return {
      ...fallback,
      contextWindowTokens:
        sameRun && sameModel && evidence.tokenUsage?.modelContextWindow
          ? evidence.tokenUsage.modelContextWindow
          : fallback.contextWindowTokens,
    };
  }
  if (activeRunId && evidence.runId !== activeRunId) return fallback;
  if (!runModel?.providerId || !runModel.modelId) return fallback;
  const contextWindowTokens =
    evidence.tokenUsage?.modelContextWindow ??
    runModel.contextWindowTokens ??
    evidence.contextPack?.budget.budgetTokens ??
    0;
  return {
    providerId: runModel.providerId,
    modelId: runModel.modelId,
    contextWindowTokens,
    budgetTokens: evidence.contextPack?.budget.budgetTokens ?? contextWindowTokens,
    contextWindowSource: runModel.contextWindowSource ?? 'fallback',
  };
}

export function deriveThreadSnapshot(input: ThreadSnapshotInput): ThreadSnapshot {
  const activeRun =
    input.activeRun?.sessionId === input.session.id &&
    input.activeRun.status === 'running' &&
    !input.activeRun.recovered
      ? input.activeRun
      : undefined;
  const ownedApprovals = input.pendingApprovals.filter(
    (approval) => approval.sessionId === input.session.id
  );
  const persistedTurn = latestPersistedTurn(input.runtimeEvents);
  const latestTurn: TurnSnapshot | undefined = activeRun
    ? {
        id: activeRun.runId,
        status: 'inProgress',
        startedAt: activeRun.startedAt,
      }
    : persistedTurn?.status === 'inProgress'
      ? { ...persistedTurn, status: 'interrupted' }
      : persistedTurn;
  const activeFlags = ownedApprovals.length > 0 ? (['waitingOnApproval'] as const) : [];
  const evidence = extractThreadRunEvidence(input.runEvents);
  const liveEvidenceMatches =
    Boolean(activeRun) &&
    evidence.runId === activeRun?.runId &&
    (!evidence.contextPack?.model ||
      !input.model ||
      (evidence.contextPack.model.providerId === input.model.providerId &&
        evidence.contextPack.model.modelId === input.model.modelId));
  const model = evidenceModel(evidence, input.model, activeRun?.runId);
  const context = contextUsage(
    model,
    activeRun && !liveEvidenceMatches ? {} : evidence,
    Boolean(activeRun)
  );
  const threadState = input.threadState;
  const objective = input.session.goal_objective?.trim();

  // Pending approvals are only meaningful while a turn is live. As soon as
  // the persisted turn reaches a terminal status, any still-pending prompt
  // is stale: a shell that was waiting for a user choice on a turn that
  // already finished will never see the answer. Clean those up so the UI
  // stops displaying ghosts.
  const terminalReason = cleanupReasonForTurn(latestTurn?.status);
  const terminalTurnId =
    latestTurn && latestTurn.status !== 'inProgress' ? latestTurn.id : undefined;
  let pendingApprovalCount = ownedApprovals.length;
  if (
    terminalReason &&
    ownedApprovals.length > 0 &&
    input.approvalCleanupPort &&
    input.approvalCleanupAuditSink
  ) {
    try {
      const toolCallIds = ownedApprovals.map((approval) => approval.id);
      const clearedCount = input.approvalCleanupPort.clearAllForSession(input.session.id);
      if (clearedCount > 0) {
        const auditTurnStatus = latestTurn?.status;
        if (auditTurnStatus) {
          try {
            input.approvalCleanupAuditSink({
              sessionId: input.session.id,
              turnId: terminalTurnId,
              turnStatus: auditTurnStatus,
              clearedCount,
              clearedToolCallIds: toolCallIds.slice(0, clearedCount),
              reason: terminalReason,
            });
          } catch {
            // Audit sink failures must never break the snapshot projection.
          }
        }
      }
      pendingApprovalCount = 0;
    } catch {
      // Cleanup is best-effort; the snapshot still reflects whatever the
      // caller observed.
    }
  }

  return {
    schemaVersion: APP_PROTOCOL_VERSION,
    id: input.session.id,
    title: input.session.title,
    description: input.session.description,
    mode: input.session.mode,
    updatedAt: input.session.updated_at,
    ...(input.session.workspace_root ? { workspaceRoot: input.session.workspace_root } : {}),
    pinned: threadState?.pinned ?? Boolean(input.session.pinned),
    draftPresent: Boolean(
      threadState?.composer.draft || threadState?.composer.attachmentPaths.length
    ),
    queuedTurnCount: threadState?.queue.length ?? 0,
    revision: threadState?.composer.revision ?? 0,
    ...(objective
      ? {
          goal: {
            objective,
            ...(input.session.goal_status ? { status: input.session.goal_status } : {}),
            ...(input.session.goal_token_budget != null
              ? { tokenBudget: input.session.goal_token_budget }
              : {}),
            tokensUsed: input.session.goal_tokens_used ?? 0,
            timeUsedSeconds: input.session.goal_time_used_seconds ?? 0,
            ...(input.session.goal_created_at ? { createdAt: input.session.goal_created_at } : {}),
            ...(input.session.goal_updated_at ? { updatedAt: input.session.goal_updated_at } : {}),
          },
        }
      : {}),
    status: activeRun ? { type: 'active', activeFlags: [...activeFlags] } : { type: 'idle' },
    ...(latestTurn ? { latestTurn } : {}),
    pendingApprovalCount,
    ...(model ? { model } : {}),
    ...(context ? { context } : {}),
    subagents: input.subagents.map((task) => ({
      id: task.id,
      childSessionId: task.child_session_id,
      role: task.role,
      description: task.description,
      status: task.status,
      ...(task.error ? { error: task.error } : {}),
      ...(task.started_at ? { startedAt: task.started_at } : {}),
      ...(task.completed_at ? { completedAt: task.completed_at } : {}),
    })),
  };
}
