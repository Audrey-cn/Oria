import type {
  ToolHost,
  ToolHostCall,
  ToolHostContext,
  ToolHostResult,
  AgentToolDefinition,
  ToolApprovalMetadata,
  ToolRiskMetadata,
  ToolFailureMetadata,
  AgentTool,
} from '@oria/agent-core';
import { classifyExecutionFailure, isAgentToolResult } from '@oria/agent-core';
import { toolRegistryService } from '../../modules/tool-registry';
import type {
  ApprovalDecision,
  ApprovalOwnerContext,
} from '../../modules/tool-registry/approval-manager';
import { formatOrOffloadToolOutput } from '../../modules/tool-registry/tool-ergonomics';
import {
  filterToolsForRequest,
  type ToolRoutingRequest,
} from '../../modules/agent-bridge/tool-policy';
import { ResearchEvidenceLedger } from './research-evidence-ledger';
import {
  withAuthorizedExecution,
  type AuthorizedExecution,
  type AuthorizedExecutionClaims,
  type VerifiedExecutionReceipt,
} from '../../modules/execution-policy';
import { withTrustedCommandStdin, type TrustedCommandStdin } from '../../modules/command-executor';

interface AuthorizedApprovalMetadata extends ToolApprovalMetadata {
  authorizedExecution?: AuthorizedExecution;
  authorizationClaims?: AuthorizedExecutionClaims;
  readonly outcome?: ApprovalDecision['outcome'];
  readonly decision?: ApprovalDecision['decision'];
}

function publicApprovalMetadata(approval: AuthorizedApprovalMetadata): ToolApprovalMetadata {
  return {
    approved: approval.approved,
    reason: approval.reason,
    ...(approval.detail ? { detail: approval.detail } : {}),
  };
}

export interface ToolRegistryHostOptions {
  request?: ToolRoutingRequest;
  /** Exact/wildcard capability view inherited by a delegated child. */
  allowedTools?: readonly string[];
  /** Run-local contract used when constructing closure-bound definitions. */
  workspaceContract?: import('../../shared/contracts').WorkspaceContract;
  /** Main-process owner facts inherited by every approval request in this host. */
  permissionOwner?: Omit<ApprovalOwnerContext, 'requestId' | 'toolCallId' | 'workspaceRoot'>;
  /** Main-process-only bytes capability for fixed unattended stdin execution. */
  trustedCommandStdin?: TrustedCommandStdin;
  /** Override the execution seam when embedding or testing this adapter. */
  dependencies?: ToolRegistryHostDependencies;
}

/** The small Tool Registry surface used when executing an owned tool call. */
export interface ToolRegistryHostDependencies {
  listTools?(context?: ToolHostContext): Promise<AgentTool[]>;
  classifyRisk(toolName: string, input: Record<string, unknown>): ToolRiskMetadata;
  getActiveSessionId(): string | null;
  requestApprovalDetailed(
    sessionId: string,
    toolName: string,
    input: Record<string, unknown>
  ): Promise<AuthorizedApprovalMetadata>;
  requestApprovalDetailedCancellable?(
    sessionId: string,
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<AuthorizedApprovalMetadata>;
  requestApprovalForExecution?(
    sessionId: string,
    toolName: string,
    input: Record<string, unknown>,
    owner: {
      requestId: string;
      toolCallId: string;
      runId: string;
      workspaceRoot?: string;
    },
    signal?: AbortSignal
  ): Promise<AuthorizedApprovalMetadata>;
  consumeAuthorizedExecution(
    authorization: AuthorizedExecution,
    claims: AuthorizedExecutionClaims
  ): VerifiedExecutionReceipt | undefined;
  consumeVerifiedExecution(
    receipt: VerifiedExecutionReceipt,
    claims: AuthorizedExecutionClaims,
    toolName: string,
    input: Record<string, unknown>,
    workspaceRoot?: string
  ): boolean;
  executeToolCall(
    toolName: string,
    input: Record<string, unknown>,
    receipt?: VerifiedExecutionReceipt,
    authorizationClaims?: AuthorizedExecutionClaims
  ): Promise<string>;
  /** Injectable bounded backoff seam for deterministic tests. */
  sleep?(delayMs: number): Promise<void>;
}

interface RegistryToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface ResearchRetrievalCacheEntry {
  output: unknown;
  images?: ToolHostResult['images'];
  sourceCallId: string;
  fetchedAt?: string;
}

const RESEARCH_RETRIEVAL_TOOLS = new Set([
  'fetch_web_content',
  'search_web',
  'search_github_repositories',
]);

function stableToolInput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableToolInput);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, stableToolInput(nested)])
  );
}

function retrievalCacheKey(call: ToolHostCall): string | undefined {
  if (!RESEARCH_RETRIEVAL_TOOLS.has(call.toolName)) return undefined;
  return `${call.toolName}:${JSON.stringify(stableToolInput(call.input))}`;
}

function isAllowedTool(allowedTools: readonly string[], toolName: string): boolean {
  return allowedTools.some(
    (allowed) =>
      allowed === toolName ||
      ((allowed.endsWith('.*') || allowed.endsWith('_*')) &&
        toolName.startsWith(allowed.slice(0, -1)))
  );
}

/** Convert a registry tool's public definition into the core-owned contract. */
export function toAgentToolDefinition(tool: RegistryToolDefinition): AgentToolDefinition {
  return {
    name: tool.name,
    description: tool.description,
    // The existing registry exposes a broad Record type; its tool builders
    // produce JSON schema objects, which are narrowed at this owned boundary.
    inputSchema: tool.inputSchema as AgentToolDefinition['inputSchema'],
  };
}

function cancelledToolResult(
  call: ToolHostCall,
  risk: ToolRiskMetadata,
  approval?: ToolApprovalMetadata
): ToolHostResult {
  return {
    output: `Tool "${call.toolName}" was cancelled before execution.`,
    isError: true,
    metadata: {
      risk,
      ...(approval ? { approval } : {}),
      failure: toolFailure(
        'cancelled',
        'cancelled',
        false,
        `Tool "${call.toolName}" was cancelled before execution.`
      ),
    },
  };
}

function toolFailure(
  code: ToolFailureMetadata['code'],
  disposition: ToolFailureMetadata['disposition'],
  retryable: boolean,
  message: string
): ToolFailureMetadata {
  return { code, disposition, retryable, message };
}

function failureMessage(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (!value || typeof value !== 'object') return fallback;
  const record = value as Record<string, unknown>;
  for (const candidate of [record.error, record.message, record.stderr, record.detail]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return fallback;
}

function classifyFailureMessage(message: string): ToolFailureMetadata {
  return classifyExecutionFailure(message, {
    origin: 'tool_runtime',
    fallbackCode: 'execution_failed',
    fallbackDisposition: 'model_correctable',
    fallbackRetryable: false,
  });
}

function structuredFailure(value: unknown): ToolFailureMetadata | undefined {
  if (isAgentToolResult(value)) {
    if (!value.isError) return undefined;
    const existing = value.metadata?.failure;
    if (existing && typeof existing === 'object') return existing as ToolFailureMetadata;
    return classifyFailureMessage(failureMessage(value.output, 'Tool execution failed.'));
  }
  const values = Array.isArray(value) ? value : [value];
  for (const entry of values) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const status = typeof record.status === 'string' ? record.status.toLowerCase() : '';
    const exitCode = typeof record.exitCode === 'number' ? record.exitCode : undefined;
    const executionState =
      record.executionState === 'not_started' ||
      record.executionState === 'confirmed_stopped' ||
      record.executionState === 'termination_unconfirmed'
        ? record.executionState
        : undefined;
    const failed =
      record.success === false ||
      [
        'error',
        'failed',
        'timeout',
        'timed_out',
        'cancelled',
        'canceled',
        'denied',
        'blocked',
      ].includes(status) ||
      (exitCode !== undefined && exitCode !== 0);
    if (failed) {
      const classified = classifyFailureMessage(
        failureMessage(record, status ? `Tool execution ${status}.` : 'Tool execution failed.')
      );
      return executionState === 'termination_unconfirmed'
        ? {
            ...classified,
            disposition: 'indeterminate',
            retryable: false,
            executionState,
          }
        : executionState
          ? { ...classified, executionState }
          : classified;
    }
  }
  if (typeof value === 'string' && value.startsWith('Tool execution error:')) {
    return classifyFailureMessage(value.slice('Tool execution error:'.length).trim());
  }
  return undefined;
}

class ToolCallTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Tool execution timed out after ${timeoutMs}ms.`);
  }
}

class ToolCallAbortUnconfirmedError extends Error {
  constructor(readonly graceMs: number) {
    super(`Tool execution cancellation was not confirmed after ${graceMs}ms.`);
  }
}

async function executeWithControls<T>(
  execute: (signal?: AbortSignal) => Promise<T>,
  timeoutMs: number | undefined,
  parentSignal: AbortSignal | undefined,
  abortGraceMs = 4_000
): Promise<T> {
  if (parentSignal?.aborted) throw new DOMException('Tool execution aborted.', 'AbortError');
  const controller = new AbortController();
  let abortTimer: ReturnType<typeof setTimeout> | undefined;
  const abortFromParent = () => {
    controller.abort(parentSignal?.reason);
    abortTimer = setTimeout(
      () => rejectControl(new ToolCallAbortUnconfirmedError(abortGraceMs)),
      abortGraceMs
    );
  };
  parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectControl!: (reason: unknown) => void;
  const control = new Promise<never>((_resolve, reject) => {
    rejectControl = reject;
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        const error = new ToolCallTimeoutError(timeoutMs);
        reject(error);
        controller.abort(error);
      }, timeoutMs);
    }
  });
  try {
    return await Promise.race([execute(controller.signal), control]);
  } finally {
    if (timer) clearTimeout(timer);
    if (abortTimer) clearTimeout(abortTimer);
    parentSignal?.removeEventListener('abort', abortFromParent);
  }
}

function retryDelay(attempt: number): number {
  return Math.min(100 * 2 ** Math.max(0, attempt - 1), 1_000);
}

/**
 * ToolHost adapter — wraps New CC's existing tool-registry. Does NOT rebuild
 * tools; it exposes `createTools` / `executeToolCall` through the core port, and
 * routes every tool call through the existing permission-policy flow before running.
 */
export class ToolRegistryHost implements ToolHost {
  private readonly toolsByName = new Map<string, AgentTool>();
  private readonly researchEvidence = new ResearchEvidenceLedger();
  private readonly researchRetrievalCache = new Map<string, ResearchRetrievalCacheEntry>();
  private discoveryCompleted = false;

  constructor(private readonly options: ToolRegistryHostOptions = {}) {}

  async listTools(context?: ToolHostContext): Promise<AgentToolDefinition[]> {
    const allTools = this.options.dependencies?.listTools
      ? await this.options.dependencies.listTools(context)
      : await toolRegistryService.createToolsForContext(
          context?.cwd,
          this.options.workspaceContract
        );
    const routedTools = filterToolsForRequest(allTools, this.options.request);
    const tools = this.options.allowedTools
      ? routedTools.filter((tool) => isAllowedTool(this.options.allowedTools!, tool.name))
      : routedTools;
    this.toolsByName.clear();
    for (const tool of tools) this.toolsByName.set(tool.name, tool);
    this.discoveryCompleted = true;
    return tools.map(toAgentToolDefinition);
  }

  async execute(call: ToolHostCall, context?: ToolHostContext): Promise<ToolHostResult> {
    const registry = this.options.dependencies ?? toolRegistryService;
    if (this.options.allowedTools && !isAllowedTool(this.options.allowedTools, call.toolName)) {
      return {
        output: `Tool "${call.toolName}" is not available in this delegated context.`,
        isError: true,
        metadata: {
          failure: toolFailure(
            'tool_unavailable',
            'model_correctable',
            false,
            `Tool "${call.toolName}" is not available in this delegated context.`
          ),
        },
      };
    }
    if (this.discoveryCompleted && !this.toolsByName.has(call.toolName)) {
      return {
        output: `Tool "${call.toolName}" is not registered for this run.`,
        isError: true,
        metadata: {
          failure: toolFailure(
            'tool_unavailable',
            'model_correctable',
            false,
            `Tool "${call.toolName}" is not registered for this run.`
          ),
        },
      };
    }
    let risk: ToolRiskMetadata;
    try {
      risk = registry.classifyRisk(call.toolName, call.input);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        output: `Tool "${call.toolName}" was not executed because risk classification failed: ${message}`,
        isError: true,
        metadata: {
          failure: toolFailure('contract_violation', 'fatal', false, message),
        },
      };
    }

    // Avoid starting approval or execution for work the caller has already cancelled.
    if (context?.signal?.aborted) {
      return cancelledToolResult(call, risk);
    }

    // The ApprovalManager owns all policy decisions, including automatic safe-read
    // approval and cautious write confirmation. Skipping it for non-dangerous tools
    // would bypass `autoApproveReadOnly` and `fileWriteConfirmation`.
    let approval: AuthorizedApprovalMetadata;
    const sessionId =
      this.options.permissionOwner?.presentationSessionId ??
      context?.sessionId ??
      registry.getActiveSessionId() ??
      'default';
    try {
      if (registry.requestApprovalForExecution) {
        approval = await registry.requestApprovalForExecution(
          sessionId,
          call.toolName,
          call.input,
          {
            ...this.options.permissionOwner,
            requestId: `permission:${this.options.permissionOwner?.runId ?? context?.runId ?? sessionId}:${call.toolCallId}`,
            toolCallId: call.toolCallId,
            runId: this.options.permissionOwner?.runId ?? context?.runId ?? sessionId,
            ...(context?.cwd ? { workspaceRoot: context.cwd } : {}),
          },
          context?.signal
        );
      } else {
        const pendingApproval =
          context?.signal && registry.requestApprovalDetailedCancellable
            ? registry.requestApprovalDetailedCancellable(
                sessionId,
                call.toolName,
                call.input,
                context.signal
              )
            : registry.requestApprovalDetailed(sessionId, call.toolName, call.input);
        if (context?.signal) {
          const outcome = await raceApprovalWithAbort(pendingApproval, context.signal);
          if (outcome.aborted) return cancelledToolResult(call, risk);
          approval = outcome.approval;
        } else {
          approval = await pendingApproval;
        }
      }
    } catch (error) {
      if (context?.signal?.aborted) return cancelledToolResult(call, risk);
      const message = error instanceof Error ? error.message : String(error);
      return {
        output: `Tool "${call.toolName}" was not executed because approval failed: ${message}`,
        isError: true,
        metadata: {
          risk,
          failure: toolFailure('contract_violation', 'fatal', false, message),
        },
      };
    }
    if (!approval.approved) {
      const rejectionDetail = approval.detail?.trim();
      const unavailable = approval.outcome === 'unavailable';
      const recoveryAction = approval.decision?.recoveryAction;
      const recoveryHint =
        recoveryAction === 'open-system-settings'
          ? 'Open System Settings, grant the required permission, and retry.'
          : recoveryAction === 'install-tool'
            ? 'Install or configure the required tool, then retry.'
            : recoveryAction === 'connect-service'
              ? 'Connect the required service in Settings, then retry.'
              : undefined;
      return {
        output: unavailable
          ? `Tool "${call.toolName}" is unavailable: ${rejectionDetail ?? 'A required capability is missing.'}${recoveryHint ? ` ${recoveryHint}` : ''}`
          : rejectionDetail
            ? `Tool "${call.toolName}" was blocked by command policy: ${rejectionDetail}. It was not executed.`
            : `Tool "${call.toolName}" was not approved (${approval.reason}). It was not executed.`,
        isError: true,
        metadata: {
          risk,
          approval,
          failure: toolFailure(
            unavailable
              ? 'tool_unavailable'
              : approval.reason === 'timeout'
                ? 'approval_timeout'
                : 'policy_denied',
            unavailable ? 'model_correctable' : 'blocked',
            false,
            rejectionDetail ?? `Tool approval was ${approval.reason}.`
          ),
        },
      };
    }
    const authorization = approval.authorizedExecution;
    const authorizationClaims = approval.authorizationClaims;
    if (!authorization || !authorizationClaims) {
      const message = 'Approval completed without an authorized execution token.';
      return {
        output: `Tool "${call.toolName}" was not executed: ${message}`,
        isError: true,
        metadata: {
          risk,
          failure: toolFailure('contract_violation', 'fatal', false, message),
        },
      };
    }
    const receipt = registry.consumeAuthorizedExecution(authorization, authorizationClaims);
    if (!receipt) {
      const message = 'Authorized execution token was invalid or already consumed.';
      return {
        output: `Tool "${call.toolName}" was not executed: ${message}`,
        isError: true,
        metadata: {
          risk,
          failure: toolFailure('contract_violation', 'fatal', false, message),
        },
      };
    }
    const approvalMetadata = publicApprovalMetadata(approval);
    // The signal may have changed between approval and the effectful registry call;
    // never execute after cancellation.
    if (context?.signal?.aborted) {
      return cancelledToolResult(call, risk, approvalMetadata);
    }

    if (call.toolName === 'validate_research_evidence') {
      return {
        output: JSON.stringify(this.researchEvidence.validate(call.input)),
        isError: false,
        metadata: { risk, approval: approvalMetadata },
      };
    }

    const runTool = this.toolsByName.get(call.toolName);
    const defersToTerminalEffect =
      call.toolName === 'run_commands' || call.toolName.startsWith('plugin_');
    if (
      runTool &&
      !defersToTerminalEffect &&
      !registry.consumeVerifiedExecution(
        receipt,
        authorizationClaims,
        call.toolName,
        call.input,
        context?.cwd
      )
    ) {
      const message = 'Authorized execution did not match the actual tool input.';
      return {
        output: `Tool "${call.toolName}" was not executed: ${message}`,
        isError: true,
        metadata: {
          risk,
          approval: approvalMetadata,
          failure: toolFailure('contract_violation', 'fatal', false, message),
        },
      };
    }
    const cacheKey = retrievalCacheKey(call);
    const cached = cacheKey ? this.researchRetrievalCache.get(cacheKey) : undefined;
    if (cached) {
      const receipts = this.researchEvidence.recordToolResult(
        call.toolCallId,
        call.toolName,
        call.input,
        cached.output,
        false,
        {
          cacheHit: true,
          sourceCallId: cached.sourceCallId,
          ...(cached.fetchedAt ? { fetchedAt: cached.fetchedAt } : {}),
        }
      );
      const formattedOutput = formatOrOffloadToolOutput(cached.output, {
        stepId: call.toolCallId,
      });
      return {
        output: this.researchEvidence.attachReceipts(formattedOutput, receipts),
        isError: false,
        ...(cached.images?.length ? { images: cached.images } : {}),
        metadata: {
          risk,
          approval: approvalMetadata,
          attempts: 0,
          cacheHit: true,
          sourceCallId: cached.sourceCallId,
        },
      };
    }
    const maxAttempts = runTool?.retryable ? Math.max(1, (runTool.maxRetries ?? 0) + 1) : 1;
    let attempts = 0;
    let rawOutput: unknown;
    let failure: ToolFailureMetadata | undefined;
    while (attempts < maxAttempts) {
      attempts += 1;
      try {
        rawOutput = await executeWithControls(
          (signal) =>
            runTool
              ? Promise.resolve(
                  runTool.execute(
                    call.input,
                    withAuthorizedExecution(
                      withTrustedCommandStdin(
                        {
                          agentId: context?.agentId ?? 'newcc-tool-registry',
                          iteration: context?.iteration ?? 0,
                          ...context,
                          signal,
                        },
                        this.options.trustedCommandStdin
                      ),
                      receipt,
                      authorizationClaims
                    )
                  )
                )
              : registry.executeToolCall(call.toolName, call.input, receipt, authorizationClaims),
          runTool?.timeoutMs,
          context?.signal
        );
        failure = structuredFailure(rawOutput);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failure =
          error instanceof ToolCallTimeoutError
            ? {
                ...classifyExecutionFailure(message, { origin: 'host_deadline' }),
                disposition: 'indeterminate',
                retryable: false,
                executionState: 'termination_unconfirmed',
              }
            : error instanceof ToolCallAbortUnconfirmedError
              ? {
                  ...classifyExecutionFailure(message, { origin: 'tool_runtime' }),
                  disposition: 'indeterminate',
                  retryable: false,
                  executionState: 'termination_unconfirmed',
                }
              : classifyFailureMessage(message);
        rawOutput = `Tool execution error: ${message}`;
      }
      const shouldRetry =
        Boolean(failure?.retryable) &&
        Boolean(runTool?.retryable) &&
        attempts < maxAttempts &&
        !context?.signal?.aborted;
      if (!shouldRetry) break;
      const delay = retryDelay(attempts);
      if (this.options.dependencies?.sleep) await this.options.dependencies.sleep(delay);
      else await new Promise((resolve) => setTimeout(resolve, delay));
    }
    const richOutput = isAgentToolResult(rawOutput) ? rawOutput : undefined;
    const evidenceOutput = richOutput ? richOutput.output : rawOutput;
    const formattedOutput = formatOrOffloadToolOutput(evidenceOutput, {
      stepId: call.toolCallId,
    });
    const isExecutionError = Boolean(failure);
    const receipts = this.researchEvidence.recordToolResult(
      call.toolCallId,
      call.toolName,
      call.input,
      evidenceOutput,
      isExecutionError
    );
    const output =
      receipts.length > 0
        ? this.researchEvidence.attachReceipts(formattedOutput, receipts)
        : formattedOutput;
    // executeToolCall folds execution failures into a descriptive string; surface
    // those as soft errors so the model can observe and recover.
    const result: ToolHostResult = {
      output,
      isError: isExecutionError,
      ...(richOutput?.images?.length ? { images: richOutput.images } : {}),
      metadata: {
        ...(richOutput?.metadata ?? {}),
        risk,
        approval: approvalMetadata,
        ...(runTool || failure ? { attempts } : {}),
        ...(cacheKey ? { cacheHit: false } : {}),
        ...(failure ? { failure } : {}),
      },
    };
    if (cacheKey && !isExecutionError) {
      this.researchRetrievalCache.set(cacheKey, {
        output: evidenceOutput,
        ...(result.images?.length ? { images: result.images } : {}),
        sourceCallId: call.toolCallId,
        ...(receipts[0]?.fetchedAt ? { fetchedAt: receipts[0].fetchedAt } : {}),
      });
    }
    return result;
  }
}

async function raceApprovalWithAbort(
  approval: Promise<AuthorizedApprovalMetadata>,
  signal: AbortSignal
): Promise<{ aborted: true } | { aborted: false; approval: AuthorizedApprovalMetadata }> {
  if (signal.aborted) return { aborted: true };
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<{ aborted: true }>((resolve) => {
    onAbort = () => resolve({ aborted: true });
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([
      approval.then((value) => ({ aborted: false as const, approval: value })),
      aborted,
    ]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}
