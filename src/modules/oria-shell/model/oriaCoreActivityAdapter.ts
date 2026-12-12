import type {
  AgentRunEvent,
  AgentTurnItem,
  AgentTurnItemTarget,
  DiffSummary,
  DiffSummaryFile,
  RunBlock,
} from '../../../entities/run';
import { buildRunActivity } from '../../../features/run-activity';
import type { RunActivitySnapshot } from '../../../features/run-activity';
import { historyToolCalls, historyToolId } from './oriaCoreHistoryDetails';
import { safeStringify } from '../../../shared/utils';
import type {
  OriaCoreHostEventView,
  OriaCoreHistoryMessageView,
  OriaCoreApprovalView,
  OriaCoreProjectedTool,
} from './types';

// History can omit timestamps or reuse them across turns. Keep transcript
// ownership alongside each tool so outcomes can still separate those turns.
interface ScopedOriaCoreProjectedTool extends OriaCoreProjectedTool {
  historyTurn?: number;
  anchorMessageId?: string;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function upsertTool(
  tools: readonly OriaCoreProjectedTool[],
  incoming: Omit<ScopedOriaCoreProjectedTool, 'order'>
): OriaCoreProjectedTool[] {
  const existingIndex = tools.findIndex((tool) => tool.id === incoming.id);
  if (existingIndex < 0) {
    return [...tools, { ...incoming, order: tools.length }];
  }

  const existing = tools[existingIndex];
  const next: OriaCoreProjectedTool = {
    ...existing,
    ...incoming,
    name: incoming.name === 'tool' ? existing.name : incoming.name,
    status: existing.status === 'complete' ? 'complete' : incoming.status,
    order: existing.order,
    context: incoming.context ?? existing.context,
    args: incoming.args ?? existing.args,
    result: 'result' in incoming ? incoming.result : existing.result,
    receivedAt: existing.receivedAt,
    payload: { ...existing.payload, ...incoming.payload },
  };
  const updated = [...tools];
  updated[existingIndex] = next;
  return updated;
}

export function projectOriaCoreToolEvent(
  tools: readonly OriaCoreProjectedTool[],
  event: OriaCoreHostEventView
): OriaCoreProjectedTool[] {
  if (
    event.type !== 'tool.start' &&
    event.type !== 'tool.progress' &&
    event.type !== 'tool.complete'
  ) {
    return tools as OriaCoreProjectedTool[];
  }
  const payload = record(event.payload);
  const id = nonEmptyString(payload.tool_id);
  if (!id) return tools as OriaCoreProjectedTool[];

  return upsertTool(tools, {
    id,
    name: nonEmptyString(payload.name) ?? 'tool',
    status: event.type === 'tool.complete' ? 'complete' : 'running',
    context: nonEmptyString(payload.context),
    args: optionalRecord(payload.args),
    ...('result' in payload ? { result: payload.result } : {}),
    receivedAt: event.receivedAt,
    payload,
  });
}

// A lost stream says nothing about the result of an external operation.
// Keep its identity for a later tool.complete or a durable history result.
export function interruptOriaCoreTools(tools: OriaCoreProjectedTool[]): OriaCoreProjectedTool[] {
  return tools.some((tool) => tool.status === 'running')
    ? tools.map((tool) => (tool.status === 'running' ? { ...tool, status: 'interrupted' } : tool))
    : tools;
}

export function projectOriaCoreToolHistory(
  history: readonly OriaCoreHistoryMessageView[],
  sessionId?: string,
  historyOffset = 0,
  running?: boolean
): OriaCoreProjectedTool[] {
  // Only the current invocation can still be live. Earlier turns and cached
  // transcripts cannot establish liveness from a tool call alone.
  const tail = history.findLastIndex(
    (row) =>
      row.display_kind !== 'hidden' &&
      row.display_kind !== 'steer' &&
      (row.role === 'user' || row.role === 'assistant')
  );
  let historyTurn = 0;
  let anchorMessageId: string | undefined;
  let turnTimestamp: number | undefined;
  return history.reduce<OriaCoreProjectedTool[]>((tools, message, index) => {
    if (message.display_kind === 'hidden') return tools;
    const parsedTimestamp = message.timestamp ? Date.parse(message.timestamp) : NaN;
    if (message.role === 'user' && message.display_kind !== 'steer') {
      historyTurn += 1;
      if (sessionId) {
        anchorMessageId =
          message.rowId === undefined
            ? `history-${sessionId}-${historyOffset + index}`
            : `history-${sessionId}-row-${message.rowId}`;
      }
      turnTimestamp = Number.isFinite(parsedTimestamp) ? parsedTimestamp : undefined;
    }
    const receivedAt = Number.isFinite(parsedTimestamp)
      ? parsedTimestamp
      : (turnTimestamp ?? index);
    for (const call of historyToolCalls(message)) {
      tools = upsertTool(tools, {
        ...call,
        status: running && index === tail ? 'running' : 'interrupted',
        receivedAt,
        historyTurn,
        anchorMessageId,
        payload: { tool_id: call.id, name: call.name, ...(call.args ? { args: call.args } : {}) },
      });
    }
    if (message.role !== 'tool') return tools;
    const id = historyToolId(message);
    if (!id) return tools;
    const result = 'toolResult' in message ? message.toolResult : message.content;
    const isError = message.is_error === true || message.toolStatus === 'error';
    return upsertTool(tools, {
      id,
      name: nonEmptyString(message.toolName) ?? 'tool',
      status:
        message.toolStatus === 'running'
          ? running === false || index < tail
            ? 'interrupted'
            : 'running'
          : 'complete',
      context: nonEmptyString(message.toolContext),
      args: optionalRecord(message.toolArgs),
      ...(result !== undefined ? { result } : {}),
      receivedAt,
      historyTurn,
      anchorMessageId,
      payload: {
        tool_id: id,
        name: nonEmptyString(message.toolName) ?? 'tool',
        ...(message.toolContext ? { context: message.toolContext } : {}),
        ...(message.toolArgs ? { args: message.toolArgs } : {}),
        ...(result !== undefined ? { result } : {}),
        ...(isError ? { is_error: true } : {}),
        status: message.toolStatus ?? 'complete',
      },
    });
  }, []);
}

function toolResult(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : safeStringify(value);
}

const TURN_ITEM_TYPES = new Set<AgentTurnItem['type']>([
  'assistant-message',
  'reasoning',
  'command',
  'patch',
  'tool',
  'approval',
  'task-plan',
  'artifact',
  'outcome',
]);
const TARGET_TYPES = new Set<AgentTurnItemTarget['type']>([
  'file',
  'url',
  'terminal',
  'changes',
  'preview',
  'progress',
  'text',
]);
const DIFF_KINDS = new Set<DiffSummaryFile['kind']>([
  'added',
  'modified',
  'deleted',
  'renamed',
  'untracked',
]);

function target(value: unknown): AgentTurnItemTarget | undefined {
  const candidate = record(value);
  if (
    typeof candidate.type !== 'string' ||
    !TARGET_TYPES.has(candidate.type as AgentTurnItemTarget['type']) ||
    typeof candidate.value !== 'string' ||
    !candidate.value.trim()
  ) {
    return undefined;
  }
  return {
    type: candidate.type as AgentTurnItemTarget['type'],
    value: candidate.value,
    ...(typeof candidate.title === 'string' ? { title: candidate.title } : {}),
  };
}

function turnItem(value: unknown): AgentTurnItem | undefined {
  const candidate = record(value);
  if (
    typeof candidate.itemId !== 'string' ||
    typeof candidate.type !== 'string' ||
    !TURN_ITEM_TYPES.has(candidate.type as AgentTurnItem['type'])
  ) {
    return undefined;
  }
  const directTarget = target(candidate.target);
  const targets = Array.isArray(candidate.targets)
    ? candidate.targets.map(target).filter((item): item is AgentTurnItemTarget => Boolean(item))
    : [];
  // B8 批3（契约 §6.5）：task-plan 载荷保留可选步骤清单（声明形状见
  // chat-shell/turnItemBuilder.ts `{id,title,status}[]`）。宿主迄今未发（缺口标注），
  // 通道至此完整——host 一经发出即进入 RunBlock.steps。
  const planSteps =
    candidate.type === 'task-plan' && Array.isArray(candidate.steps)
      ? candidate.steps.flatMap((value): NonNullable<AgentTurnItem['steps']> => {
          const step = record(value);
          const id = typeof step.id === 'string' ? step.id : undefined;
          const title = typeof step.title === 'string' ? step.title : undefined;
          const status = typeof step.status === 'string' ? step.status : undefined;
          if (id === undefined && title === undefined && status === undefined) return [];
          return [
            { ...(id ? { id } : {}), ...(title ? { title } : {}), ...(status ? { status } : {}) },
          ];
        })
      : undefined;
  return {
    itemId: candidate.itemId,
    type: candidate.type as AgentTurnItem['type'],
    ...(candidate.phase === 'start' ||
    candidate.phase === 'delta' ||
    candidate.phase === 'update' ||
    candidate.phase === 'complete' ||
    candidate.phase === 'error'
      ? { phase: candidate.phase }
      : {}),
    ...(typeof candidate.title === 'string' ? { title: candidate.title } : {}),
    ...(typeof candidate.summary === 'string' ? { summary: candidate.summary } : {}),
    ...(directTarget ? { target: directTarget } : {}),
    ...(targets.length ? { targets } : {}),
    ...(planSteps && planSteps.length ? { steps: planSteps } : {}),
  };
}

function diffSummary(value: unknown): DiffSummary | undefined {
  const candidate = record(value);
  if (candidate.hasChanges !== true || !Array.isArray(candidate.files)) return undefined;
  const files = candidate.files.flatMap((value): DiffSummaryFile[] => {
    const file = record(value);
    if (
      typeof file.path !== 'string' ||
      typeof file.kind !== 'string' ||
      !DIFF_KINDS.has(file.kind as DiffSummaryFile['kind'])
    ) {
      return [];
    }
    return [
      {
        path: file.path,
        kind: file.kind as DiffSummaryFile['kind'],
        ...(typeof file.additions === 'number' ? { additions: file.additions } : {}),
        ...(typeof file.deletions === 'number' ? { deletions: file.deletions } : {}),
      },
    ];
  });
  const additions =
    typeof candidate.additions === 'number'
      ? candidate.additions
      : files.reduce((total, file) => total + (file.additions ?? 0), 0);
  const deletions =
    typeof candidate.deletions === 'number'
      ? candidate.deletions
      : files.reduce((total, file) => total + (file.deletions ?? 0), 0);
  return {
    fileCount: typeof candidate.fileCount === 'number' ? candidate.fileCount : files.length,
    additions,
    deletions,
    hasChanges: true,
    files,
    ...(candidate.reviewRequired === true ? { reviewRequired: true } : {}),
    ...(candidate.reviewStatus === 'pending' ||
    candidate.reviewStatus === 'accepted' ||
    candidate.reviewStatus === 'reverted' ||
    candidate.reviewStatus === 'mixed'
      ? { reviewStatus: candidate.reviewStatus }
      : {}),
  };
}

/** Infer output references only; filesystem access remains workspace-scoped in main. */
export function inferOriaCoreToolArtifact(tool: OriaCoreProjectedTool): AgentTurnItem | undefined {
  if (tool.status !== 'complete' || tool.payload.is_error === true) return;
  if (
    !/write|create|save|edit|search_replace|patch|generate|export|render|screenshot|draw/i.test(
      tool.name
    )
  )
    return;
  let structured = record(tool.result);
  if (typeof tool.result === 'string') {
    try {
      structured = record(JSON.parse(tool.result));
    } catch {
      /* Plain tool text. */
    }
  }
  // Fail closed: JSON/string error payloads must not publish args.path as an output.
  if (structured.error) return;
  const paths = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== 'string') return;
    const path = value.trim();
    if (!path || /[\n\r\0]/.test(path) || /^[a-z]+:\/\//i.test(path)) return;
    if (/\.[a-z0-9]{1,12}$/i.test(path)) paths.add(path);
  };
  for (const key of ['path', 'file', 'filepath', 'output']) add(tool.args?.[key]);
  const result = toolResult(tool.result) ?? '';
  for (const match of result.matchAll(
    /(?:Wrote|Saved|Created|Updated)\s+[`"']?([^\s`"']+\.[a-zA-Z0-9]{1,12})/gi
  ))
    add(match[1]);
  for (const key of ['path', 'file', 'filepath', 'output']) add(structured[key]);
  if (!paths.size) return;
  return {
    itemId: `oria-core-output:${tool.id}`,
    type: 'artifact',
    phase: 'complete',
    targets: [...paths].map((value) => ({
      // The shared target contract uses file; outcomeIndex classifies images by extension.
      type: 'file',
      value,
      title: value.replaceAll('\\', '/').split('/').at(-1) || value,
    })),
  };
}

function toolOutcomeMetadata(tool: OriaCoreProjectedTool) {
  const result = record(tool.result);
  const item = turnItem(
    result.turn_item ?? result.turnItem ?? tool.payload.turn_item ?? tool.payload.turnItem
  );
  const diff = diffSummary(
    result.diff_summary ??
      result.diffSummary ??
      tool.payload.diff_summary ??
      tool.payload.diffSummary
  );
  return { item: item ?? inferOriaCoreToolArtifact(tool), diff };
}

function activityEvents(
  sessionId: string,
  tools: readonly OriaCoreProjectedTool[]
): AgentRunEvent[] {
  return tools.map((tool) => {
    const interrupted = tool.status === 'interrupted';
    const outcome = interrupted ? undefined : toolOutcomeMetadata(tool);
    const status =
      tool.status === 'interrupted' || tool.payload.is_error === true ? 'error' : tool.status;
    return {
      id: `oria-core-tool:${tool.id}`,
      anchorMessageId: (tool as ScopedOriaCoreProjectedTool).anchorMessageId,
      sessionId,
      runId:
        (tool as ScopedOriaCoreProjectedTool).historyTurn !== undefined
          ? `oria-core:${sessionId}:history-turn:${(tool as ScopedOriaCoreProjectedTool).historyTurn}`
          : `oria-core:${sessionId}`,
      stepId: tool.id,
      toolUseId: tool.id,
      toolName: tool.name,
      eventType:
        status === 'error'
          ? 'run:step:error'
          : tool.status === 'complete'
            ? 'run:step:complete'
            : 'run:step:start',
      order: tool.order,
      kind: 'tool',
      title: tool.name,
      detail: tool.context,
      input: tool.args,
      result: toolResult(tool.result),
      status,
      ...(interrupted && { executionStatus: 'interrupted' as const }),
      timestamp: new Date(tool.receivedAt),
      ...(outcome?.item ? { turnItem: outcome.item } : {}),
      ...(outcome?.diff ? { diffSummary: outcome.diff } : {}),
    };
  });
}

function approvalStatus(status: OriaCoreApprovalView['status']): 'running' | 'complete' | 'error' {
  if (status === 'pending') return 'running';
  if (status === 'approved_once' || status === 'approved_session' || status === 'approved_always') {
    return 'complete';
  }
  return 'error';
}

function approvalEvents(
  sessionId: string,
  approvals: readonly OriaCoreApprovalView[],
  orderOffset: number
): AgentRunEvent[] {
  return approvals.map((approval, index) => {
    const status = approvalStatus(approval.status);
    return {
      id: `oria-core-approval:${approval.approvalId}`,
      sessionId,
      runId: `oria-core:${sessionId}`,
      stepId: `approval:${approval.approvalId}`,
      toolUseId: approval.toolId,
      toolName: approval.toolName,
      eventType:
        status === 'running'
          ? 'run:step:start'
          : status === 'complete'
            ? 'run:step:complete'
            : 'run:step:error',
      order: orderOffset + index,
      kind: 'approval',
      title: approval.description || 'Approval required',
      detail: approval.description,
      input: {
        approvalId: approval.approvalId,
        command: approval.command,
        choices: approval.choices,
        ...(approval.cwd ? { cwd: approval.cwd } : {}),
      },
      ...(approval.error ? { error: approval.error } : {}),
      status,
      timestamp: new Date(approval.createdAt * 1000),
      turnItem: {
        itemId: `approval:${approval.approvalId}`,
        type: 'approval',
        phase: status === 'running' ? 'start' : status === 'complete' ? 'complete' : 'error',
        status,
        title: approval.description || 'Approval required',
        summary: approval.description,
      },
    };
  });
}

function approvalHint(approvals: readonly OriaCoreApprovalView[]) {
  const approval = approvals.find((item) => item.status === 'pending');
  if (!approval) return null;
  return {
    sessionId: approval.sessionId,
    toolCallId: approval.toolId ?? approval.approvalId,
    toolName: approval.toolName ?? 'tool',
    input: { command: approval.command },
    riskReason: approval.description,
  };
}

// The terminal guard persists a structured blocked result even when the approval
// collection is no longer available after a restart. Never infer a refusal from
// arbitrary stdout, a nonzero exit code, or the name of another running tool.
function blockedResult(block: RunBlock): RunBlock['approvalGate'] {
  if (
    !block.result?.startsWith('{') ||
    !/^(terminal|bash|shell|run_command|execute_code)$/i.test(block.toolName ?? '')
  )
    return;
  let result: Record<string, unknown>;
  try {
    result = record(JSON.parse(block.result));
  } catch {
    return;
  }
  if (result.status !== 'blocked') return;
  const error = nonEmptyString(result.error) ?? '';
  if (/^BLOCKED: (?:Command|Action|execute_code script) denied by user\b/i.test(error))
    return 'denied';
  if (
    /^BLOCKED: (?:Command|Action|execute_code script) timed out without user response\b/i.test(
      error
    )
  )
    return 'timed_out';
  return 'blocked';
}

/** Preserve the lifecycle and evidence. The operation itself may still be awaiting consent. */
function withApprovalGates(
  tools: readonly OriaCoreProjectedTool[],
  blocks: RunBlock[],
  approvals: readonly OriaCoreApprovalView[]
): RunBlock[] {
  const gates = new Map<string, RunBlock['approvalGate']>();
  for (const approval of approvals) {
    const status = approval.status;
    if (
      status !== 'pending' &&
      status !== 'denied' &&
      status !== 'timed_out' &&
      status !== 'cancelled' &&
      status !== 'interrupted'
    )
      continue;
    let toolId = approval.toolId;
    // Older gateways omit tool_id. A single exact, live match is sufficient
    // for a display hint only. Never move the interactive approval by command.
    if (!toolId && status === 'pending' && approval.command.trim()) {
      const matches = tools.filter(
        (tool) =>
          tool.status === 'running' &&
          (!approval.toolName || approval.toolName === tool.name) &&
          (!approval.cwd || !tool.args?.cwd || tool.args.cwd === approval.cwd) &&
          (tool.args?.command ?? tool.args?.cmd) === approval.command
      );
      if (matches.length === 1) toolId = matches[0]!.id;
    }
    if (toolId && gates.get(toolId) !== 'pending') {
      gates.set(toolId, status === 'interrupted' ? 'cancelled' : status);
    }
  }
  return blocks.map((block) => {
    if (block.kind !== 'tool' && block.kind !== 'terminal') return block;
    const gate = gates.get(block.id);
    const approvalGate =
      gate === 'pending' && block.status !== 'running' && block.status !== 'pending'
        ? blockedResult(block)
        : (gate ?? blockedResult(block));
    return approvalGate ? { ...block, approvalGate } : block;
  });
}

export function buildOriaCoreActivitySnapshot(
  sessionId: string,
  tools: readonly OriaCoreProjectedTool[],
  requests: readonly OriaCoreApprovalView[]
): RunActivitySnapshot {
  const approvals = requests.filter((request) => request.sessionId === sessionId);
  const activeTool = [...tools].reverse().find((tool) => tool.status === 'running');
  const toolEvents = activityEvents(sessionId, tools);
  const snapshot = buildRunActivity(
    sessionId,
    [...toolEvents, ...approvalEvents(sessionId, approvals, toolEvents.length)],
    {
      includeFullTrace: true,
      activeToolCall: activeTool
        ? { sessionId, toolName: activeTool.name, input: activeTool.args ?? activeTool.payload }
        : null,
      pendingApproval: approvalHint(approvals),
    }
  );
  const toolIds = new Set(tools.map((tool) => tool.id));
  return {
    ...snapshot,
    runBlocks: withApprovalGates(tools, snapshot.runBlocks, approvals),
    approvalPlacements: Object.fromEntries(
      approvals.map((approval) => [
        approval.approvalId,
        approval.toolId && toolIds.has(approval.toolId)
          ? { toolId: approval.toolId }
          : { standalone: true },
      ])
    ),
  };
}
