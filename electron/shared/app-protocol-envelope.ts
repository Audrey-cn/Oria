import {
  APP_PROTOCOL_VERSION,
  type AppProtocolEnvelope,
  type AppProtocolCursor,
  type AppSnapshot,
  type CapabilityEntry,
  type ContextUsageSnapshot,
  type ModelRuntimeProfile,
  type SubagentSnapshot,
  type ThreadSnapshot,
  type ThreadStatus,
  type TurnSnapshot,
  type ThreadGoalSnapshot,
} from '../modules/app-protocol/types';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_THREADS = 10_000;
const MAX_SUBAGENTS = 10_000;
const CAPABILITY_IDS = new Set<string>([
  'app-server',
  'plugins',
  'mcp',
  'automations',
  'buddy-subagents',
  'remote-connections',
  'ssh',
  'voice-input',
]);

function record(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(message);
  return value as Record<string, unknown>;
}

function text(value: unknown, message: string): string {
  if (typeof value !== 'string') throw new TypeError(message);
  return value;
}

function count(value: unknown, message: string): number {
  if (!Number.isFinite(value) || Number(value) < 0) throw new TypeError(message);
  return Number(value);
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function threadStatus(value: unknown): ThreadStatus {
  const input = record(value, 'App Protocol thread status is invalid.');
  if (input.type === 'notLoaded' || input.type === 'idle') return { type: input.type };
  if (input.type === 'systemError') {
    return {
      type: 'systemError',
      ...(optionalText(input.message) ? { message: optionalText(input.message) } : {}),
    };
  }
  if (
    input.type === 'active' &&
    Array.isArray(input.activeFlags) &&
    input.activeFlags.every((flag) => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput')
  ) {
    return { type: 'active', activeFlags: [...new Set(input.activeFlags)] };
  }
  throw new TypeError('App Protocol thread status is invalid.');
}

function turn(value: unknown): TurnSnapshot {
  const input = record(value, 'App Protocol turn is invalid.');
  if (!['completed', 'interrupted', 'failed', 'inProgress'].includes(String(input.status))) {
    throw new TypeError('App Protocol turn status is invalid.');
  }
  return {
    id: text(input.id, 'App Protocol turn id is invalid.'),
    status: input.status as TurnSnapshot['status'],
    ...(optionalText(input.startedAt) ? { startedAt: optionalText(input.startedAt) } : {}),
    ...(optionalText(input.completedAt) ? { completedAt: optionalText(input.completedAt) } : {}),
    ...(optionalText(input.error) ? { error: optionalText(input.error) } : {}),
  };
}

function model(value: unknown): ModelRuntimeProfile {
  const input = record(value, 'App Protocol model is invalid.');
  const source = String(input.contextWindowSource);
  if (!['provider-metadata', 'built-in-catalog', 'manual-override', 'fallback'].includes(source)) {
    throw new TypeError('App Protocol model source is invalid.');
  }
  return {
    providerId: text(input.providerId, 'App Protocol provider id is invalid.'),
    modelId: text(input.modelId, 'App Protocol model id is invalid.'),
    contextWindowTokens: count(input.contextWindowTokens, 'App Protocol model window is invalid.'),
    budgetTokens: count(input.budgetTokens, 'App Protocol model budget is invalid.'),
    contextWindowSource: source as ModelRuntimeProfile['contextWindowSource'],
    ...(input.maxOutputTokens === undefined
      ? {}
      : {
          maxOutputTokens: count(input.maxOutputTokens, 'App Protocol output budget is invalid.'),
        }),
  };
}

function context(value: unknown): ContextUsageSnapshot {
  const input = record(value, 'App Protocol context is invalid.');
  if (input.source !== 'live' && input.source !== 'history') {
    throw new TypeError('App Protocol context source is invalid.');
  }
  if (input.measurement !== 'provider-reported' && input.measurement !== 'estimated') {
    throw new TypeError('App Protocol context measurement is invalid.');
  }
  const result: ContextUsageSnapshot = {
    estimatedTokens: count(input.estimatedTokens, 'App Protocol context usage is invalid.'),
    budgetTokens: count(input.budgetTokens, 'App Protocol context budget is invalid.'),
    contextWindowTokens: count(
      input.contextWindowTokens,
      'App Protocol context window is invalid.'
    ),
    remainingTokens: count(input.remainingTokens, 'App Protocol context remainder is invalid.'),
    usageRatio: count(input.usageRatio, 'App Protocol context ratio is invalid.'),
    source: input.source,
    measurement: input.measurement,
  };
  for (const key of [
    'inputTokens',
    'outputTokens',
    'cachedInputTokens',
    'cacheWriteInputTokens',
  ] as const) {
    if (input[key] !== undefined)
      result[key] = count(input[key], `App Protocol ${key} is invalid.`);
  }
  if (optionalText(input.measuredAt)) result.measuredAt = optionalText(input.measuredAt);
  return result;
}

function subagent(value: unknown): SubagentSnapshot {
  const input = record(value, 'App Protocol subagent is invalid.');
  const role = String(input.role);
  const status = String(input.status);
  if (!['coordinator', 'worker', 'reviewer'].includes(role)) {
    throw new TypeError('App Protocol subagent role is invalid.');
  }
  if (!['pending', 'running', 'complete', 'error', 'cancelled', 'timeout'].includes(status)) {
    throw new TypeError('App Protocol subagent status is invalid.');
  }
  return {
    id: text(input.id, 'App Protocol subagent id is invalid.'),
    childSessionId: text(input.childSessionId, 'App Protocol child session id is invalid.'),
    role: role as SubagentSnapshot['role'],
    description: text(input.description, 'App Protocol subagent description is invalid.'),
    status: status as SubagentSnapshot['status'],
    ...(optionalText(input.error) ? { error: optionalText(input.error) } : {}),
    ...(optionalText(input.startedAt) ? { startedAt: optionalText(input.startedAt) } : {}),
    ...(optionalText(input.completedAt) ? { completedAt: optionalText(input.completedAt) } : {}),
  };
}

function goal(value: unknown): ThreadGoalSnapshot {
  const input = record(value, 'App Protocol thread goal is invalid.');
  const validStatuses = [
    'active',
    'paused',
    'blocked',
    'usageLimited',
    'budgetLimited',
    'complete',
  ];
  if (input.status !== undefined && !validStatuses.includes(String(input.status))) {
    throw new TypeError('App Protocol thread goal status is invalid.');
  }
  return {
    objective: text(input.objective, 'App Protocol thread goal objective is invalid.'),
    ...(input.status === undefined ? {} : { status: input.status as ThreadGoalSnapshot['status'] }),
    ...(input.tokenBudget === undefined
      ? {}
      : { tokenBudget: count(input.tokenBudget, 'App Protocol thread goal budget is invalid.') }),
    tokensUsed: count(input.tokensUsed, 'App Protocol thread goal usage is invalid.'),
    timeUsedSeconds: count(input.timeUsedSeconds, 'App Protocol thread goal time is invalid.'),
    ...(optionalText(input.createdAt) ? { createdAt: optionalText(input.createdAt) } : {}),
    ...(optionalText(input.updatedAt) ? { updatedAt: optionalText(input.updatedAt) } : {}),
  };
}

function thread(value: unknown): ThreadSnapshot {
  const input = record(value, 'App Protocol thread is invalid.');
  if (input.schemaVersion !== APP_PROTOCOL_VERSION) {
    throw new TypeError('App Protocol thread version is invalid.');
  }
  if (!Array.isArray(input.subagents) || input.subagents.length > MAX_SUBAGENTS) {
    throw new TypeError('App Protocol subagents are invalid.');
  }
  return {
    schemaVersion: APP_PROTOCOL_VERSION,
    id: text(input.id, 'App Protocol thread id is invalid.'),
    title: text(input.title, 'App Protocol thread title is invalid.'),
    description: text(input.description, 'App Protocol thread description is invalid.'),
    mode: text(input.mode, 'App Protocol thread mode is invalid.'),
    updatedAt: text(input.updatedAt, 'App Protocol thread timestamp is invalid.'),
    ...(optionalText(input.workspaceRoot)
      ? { workspaceRoot: optionalText(input.workspaceRoot) }
      : {}),
    pinned: input.pinned === true,
    draftPresent: input.draftPresent === true,
    queuedTurnCount:
      input.queuedTurnCount === undefined
        ? 0
        : count(input.queuedTurnCount, 'App Protocol queued turn count is invalid.'),
    revision:
      input.revision === undefined
        ? 0
        : count(input.revision, 'App Protocol thread revision is invalid.'),
    ...(input.goal === undefined ? {} : { goal: goal(input.goal) }),
    status: threadStatus(input.status),
    ...(input.latestTurn === undefined ? {} : { latestTurn: turn(input.latestTurn) }),
    pendingApprovalCount: count(
      input.pendingApprovalCount,
      'App Protocol approval count is invalid.'
    ),
    ...(input.model === undefined ? {} : { model: model(input.model) }),
    ...(input.context === undefined ? {} : { context: context(input.context) }),
    subagents: input.subagents.map(subagent),
  };
}

function capability(value: unknown): CapabilityEntry {
  const input = record(value, 'App Protocol capability is invalid.');
  const id = text(input.id, 'App Protocol capability id is invalid.');
  const availability = String(input.availability);
  if (!['available', 'limited', 'unavailable'].includes(availability)) {
    throw new TypeError('App Protocol capability availability is invalid.');
  }
  if (!CAPABILITY_IDS.has(id)) throw new TypeError('App Protocol capability id is invalid.');
  if (
    !Array.isArray(input.supportedActions) ||
    input.supportedActions.some((item) => typeof item !== 'string')
  ) {
    throw new TypeError('App Protocol capability actions are invalid.');
  }
  return {
    id: id as CapabilityEntry['id'],
    availability: availability as CapabilityEntry['availability'],
    summary: text(input.summary, 'App Protocol capability summary is invalid.'),
    supportedActions: [...input.supportedActions] as string[],
    ...(optionalText(input.futureDirection)
      ? { futureDirection: optionalText(input.futureDirection) }
      : {}),
  };
}

function snapshot(value: unknown): AppSnapshot {
  const input = record(value, 'App Protocol snapshot is invalid.');
  const capabilities = record(input.capabilities, 'App Protocol capabilities are invalid.');
  if (
    input.schemaVersion !== APP_PROTOCOL_VERSION ||
    !Array.isArray(input.threads) ||
    input.threads.length > MAX_THREADS ||
    capabilities.schemaVersion !== APP_PROTOCOL_VERSION ||
    !Array.isArray(capabilities.entries)
  ) {
    throw new TypeError('App Protocol snapshot shape is invalid.');
  }
  return {
    schemaVersion: APP_PROTOCOL_VERSION,
    generatedAt: text(input.generatedAt, 'App Protocol snapshot timestamp is invalid.'),
    threads: input.threads.map(thread),
    capabilities: {
      schemaVersion: APP_PROTOCOL_VERSION,
      generatedAt: text(capabilities.generatedAt, 'App Protocol capability timestamp is invalid.'),
      entries: capabilities.entries.map(capability),
    },
  };
}

export function serializeAppProtocolEnvelope(value: unknown): AppProtocolEnvelope {
  const input = record(value, 'App Protocol envelope is invalid.');
  if (
    input.schemaVersion !== APP_PROTOCOL_VERSION ||
    typeof input.epoch !== 'string' ||
    !UUID_PATTERN.test(input.epoch) ||
    !Number.isSafeInteger(input.revision) ||
    Number(input.revision) < 1
  ) {
    throw new TypeError('App Protocol envelope header is invalid.');
  }
  return {
    schemaVersion: APP_PROTOCOL_VERSION,
    epoch: input.epoch,
    revision: Number(input.revision),
    generatedAt: text(input.generatedAt, 'App Protocol envelope timestamp is invalid.'),
    snapshot: snapshot(input.snapshot),
  };
}

export function serializeAppProtocolCursor(value: unknown): AppProtocolCursor {
  const input = record(value, 'Invalid App Protocol cursor.');
  if (
    Object.keys(input).some((key) => key !== 'epoch' && key !== 'revision') ||
    typeof input.epoch !== 'string' ||
    !UUID_PATTERN.test(input.epoch) ||
    !Number.isSafeInteger(input.revision) ||
    Number(input.revision) < 1
  ) {
    throw new TypeError('Invalid App Protocol cursor.');
  }
  return { epoch: input.epoch, revision: Number(input.revision) };
}

export function formatAppProtocolCursor(cursor: AppProtocolCursor): string {
  const safe = serializeAppProtocolCursor(cursor);
  return `${safe.epoch}:${safe.revision}`;
}

export function parseAppProtocolCursor(value: string): AppProtocolCursor {
  const separator = value.lastIndexOf(':');
  if (separator <= 0) throw new TypeError('Invalid App Protocol cursor.');
  const revision = Number(value.slice(separator + 1));
  return serializeAppProtocolCursor({ epoch: value.slice(0, separator), revision });
}
