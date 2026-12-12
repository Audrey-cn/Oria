/** JSON-compatible scalar values accepted inside a tool input schema. */
export type JsonScalar = string | number | boolean | null;

/** JSON-compatible data accepted inside a tool input schema. */
export type JsonValue = JsonScalar | JsonSchemaObject | JsonValue[];

/** Recursive JSON object used to describe a tool's input payload. */
export interface JsonSchemaObject {
  [key: string]: JsonValue;
}

/**
 * JSON Schema object used to describe a tool's input payload.
 *
 * Boolean schemas (`true` / `false`) remain deferred because the existing
 * ModelClient/provider seam still requires object parameter maps. Widening the
 * contract before those adapters can translate boolean schemas would destabilize
 * their current `inputSchema` consumers.
 */
export type JsonSchema = JsonSchemaObject;

/** The risk level used by the tool approval policy. */
export type ToolRisk = 'safe' | 'cautious' | 'dangerous';

/** The kind of capability a risk classification covers. */
export type ToolRiskCategory = 'read' | 'write' | 'shell' | 'destructive';

/** A tool call's risk classification and its user-facing explanation. */
export interface ToolRiskMetadata {
  risk: ToolRisk;
  category: ToolRiskCategory;
  reason: string;
}

/** How an approval request was decided by the existing approval flow. */
export type ToolApprovalReason = 'auto' | 'allowlist' | 'user' | 'timeout' | 'rejected';

/** Approval outcome attached to a tool result when one was requested. */
export interface ToolApprovalMetadata {
  approved: boolean;
  reason: ToolApprovalReason;
  /** Policy explanation when a call is rejected before interactive approval. */
  detail?: string;
}

/** Stable reason code shared by tool, kernel, and provider runtime boundaries. */
export type ExecutionFailureCode =
  | 'invalid_input'
  | 'tool_unavailable'
  | 'policy_denied'
  | 'approval_timeout'
  | 'cancelled'
  | 'timeout'
  | 'rate_limited'
  | 'authentication'
  | 'authorization'
  | 'configuration'
  | 'network'
  | 'upstream_unavailable'
  | 'contract_violation'
  | 'execution_failed'
  | 'unknown';

/** Recovery decision made once at the execution boundary. */
export type ExecutionFailureDisposition =
  'model_correctable' | 'transient_retryable' | 'indeterminate' | 'blocked' | 'cancelled' | 'fatal';

export type ExecutionFailureOrigin =
  | 'host_deadline'
  | 'tool_runtime'
  | 'tool_upstream'
  | 'model_provider'
  | 'policy'
  | 'approval'
  | 'contract';

export type ExecutionState = 'not_started' | 'confirmed_stopped' | 'termination_unconfirmed';

/** Provider-independent failure details carried intact across runtime layers. */
export interface ExecutionFailureMetadata {
  code: ExecutionFailureCode;
  disposition: ExecutionFailureDisposition;
  retryable: boolean;
  message: string;
  origin?: ExecutionFailureOrigin;
  httpStatus?: number;
  executionState?: ExecutionState;
}

/** Backward-compatible tool-facing names for the canonical execution failure contract. */
export type ToolFailureCode = ExecutionFailureCode;
export type ToolFailureDisposition = ExecutionFailureDisposition;
export type ToolFailureMetadata = ExecutionFailureMetadata;

export interface ClassifyExecutionFailureOptions {
  origin?: ExecutionFailureOrigin;
  fallbackCode?: ExecutionFailureCode;
  fallbackDisposition?: ExecutionFailureDisposition;
  fallbackRetryable?: boolean;
}

/** Classify legacy text once; structured callers should carry this result unchanged. */
export function classifyExecutionFailure(
  detail: unknown,
  options: ClassifyExecutionFailureOptions = {}
): ExecutionFailureMetadata {
  const message =
    typeof detail === 'string'
      ? detail.trim()
      : detail instanceof Error
        ? detail.message.trim()
        : String(detail ?? '').trim();
  const normalized = message.toLowerCase();
  const httpStatusMatch = normalized.match(/\b(?:http(?:\s+status)?\s*)?(\d{3})\b/);
  const httpStatus = httpStatusMatch ? Number(httpStatusMatch[1]) : undefined;
  const metadata = (
    code: ExecutionFailureCode,
    disposition: ExecutionFailureDisposition,
    retryable: boolean
  ): ExecutionFailureMetadata => ({
    code,
    disposition,
    retryable,
    message,
    ...(options.origin ? { origin: options.origin } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
  });

  if (/\b(abort(?:ed)?|cancel(?:led|ed)?)\b/.test(normalized)) {
    return metadata('cancelled', 'cancelled', false);
  }
  if (
    httpStatus === 401 ||
    /unauthori[sz]ed|invalid api key|authentication|credential/.test(normalized)
  ) {
    return metadata('authentication', 'fatal', false);
  }
  if (httpStatus === 403 || /\bforbidden\b/.test(normalized)) {
    return metadata('authorization', 'fatal', false);
  }
  if (httpStatus === 408 || /timed?\s*out|timeout/.test(normalized)) {
    return metadata('timeout', 'transient_retryable', true);
  }
  if (httpStatus === 429 || /rate.?limit|too many requests/.test(normalized)) {
    return metadata('rate_limited', 'transient_retryable', true);
  }
  if (
    (httpStatus !== undefined && httpStatus >= 500 && httpStatus <= 599) ||
    /service unavailable|bad gateway|provider unavailable/.test(normalized)
  ) {
    return metadata('upstream_unavailable', 'transient_retryable', true);
  }
  if (/network|fetch failed|econn|enotfound|socket|connection reset/.test(normalized)) {
    return metadata('network', 'transient_retryable', true);
  }
  if (
    /blocked by .*policy|not in the allowed list|policy denied|execution denied/.test(normalized)
  ) {
    return metadata('policy_denied', 'blocked', false);
  }
  if (/invalid input|missing (?:input|required)|required field|validation|zod/.test(normalized)) {
    return metadata('invalid_input', 'model_correctable', false);
  }
  if (
    httpStatus === 400 ||
    /invalid request|not configured|missing configuration/.test(normalized)
  ) {
    return metadata('configuration', 'fatal', false);
  }
  return metadata(
    options.fallbackCode ?? 'unknown',
    options.fallbackDisposition ?? 'fatal',
    options.fallbackRetryable ?? false
  );
}

/** A provider-independent tool definition sent to a model. */
export interface AgentToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  lifecycle?: {
    /** Whether a successful call ends the current agent run. */
    completesRun?: boolean;
  };
}

/** Context supplied while a tool call executes. */
export interface AgentToolExecutionContext {
  /** Workspace root supplied by the host, when the call is workspace-scoped. */
  cwd?: string;
  sessionId?: string;
  agentId: string;
  conversationId?: string;
  runId?: string;
  iteration: number;
  toolCallId?: string;
  signal?: AbortSignal;
  metadata?: Record<string, unknown>;
}

/** Runtime context exposed to an executable tool implementation. */
export interface AgentToolContext extends AgentToolExecutionContext {
  /** Host-owned runtime snapshot. Tools may inspect it but do not own its shape. */
  snapshot?: unknown;
  /** Emit a partial progress update for long-running tool calls. */
  emitUpdate?: (update: unknown) => void;
}

/**
 * A provider-independent executable tool owned by New CC.
 *
 * Model adapters consume only the inherited definition fields. Tool hosts use
 * the execution and retry fields when invoking the implementation.
 */
export interface AgentTool<TInput = unknown, TOutput = unknown> extends AgentToolDefinition {
  timeoutMs?: number;
  retryable?: boolean;
  maxRetries?: number;
  execute: (input: TInput, context: AgentToolContext) => Promise<TOutput> | TOutput;
}

/** A call emitted by a model for a registered tool. */
export interface AgentToolCall {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

/** A provider-independent image emitted by a tool for the model to inspect. */
export interface AgentToolImagePart {
  image: string | Uint8Array | ArrayBuffer | URL;
  mediaType?: string;
}

/** Structured execution result returned to the agent loop. */
export interface AgentToolResult<TOutput = unknown> {
  output: TOutput;
  isError?: boolean;
  images?: AgentToolImagePart[];
  metadata?: {
    risk?: ToolRiskMetadata;
    approval?: ToolApprovalMetadata;
    failure?: ToolFailureMetadata;
    /** Number of execution attempts; approval and cache lookup are not attempts. */
    attempts?: number;
    [key: string]: unknown;
  };
}

/** Narrow explicit rich results while leaving ordinary `{ output: ... }` domain data untouched. */
export function isAgentToolResult(value: unknown): value is AgentToolResult<unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    'output' in value &&
    ('isError' in value ||
      'metadata' in value ||
      Array.isArray((value as { images?: unknown }).images))
  );
}

/** Backward-compatible image-specific guard used by existing adapters. */
export function isAgentToolResultWithImages(
  value: unknown
): value is AgentToolResult<unknown> & { images: AgentToolImagePart[] } {
  return isAgentToolResult(value) && Array.isArray(value.images);
}
