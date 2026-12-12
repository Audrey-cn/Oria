/** Main-process approval lifecycle backed by the sole New CC permission engine. */

import type { BrowserWindow } from 'electron';
import path from 'node:path';
import {
  ApprovalQueue,
  NewCcPermissionEngine,
  adaptToolPermissionSurface,
  type ApprovalQueueResolution,
  type AuthorizedExecution,
  type AuthorizedExecutionClaims,
  type AuthorizedExecutionIssuer,
  type PermissionDecision,
  type PermissionRequest,
  type PermissionTarget,
  type PermissionRunMode,
  type PolicyProfile,
  type PromptResolutionAction,
  createAuthorizedExecutionAuthority,
  commandExecutionFingerprint,
  permissionRequestFingerprint,
  permissionPolicyFingerprint,
  type TrustedPermissionSurfaceFacts,
} from '../execution-policy';
import type { PendingToolCall, ToolPermissionPolicy, ToolRisk, ToolRiskCategory } from './types';
import { approvalTimeoutMs, classifyRisk, DEFAULT_PERMISSION_POLICY } from './risk-classification';

export interface ApprovalDecision {
  approved: boolean;
  /** Compatibility projection consumed by the current ToolHost contract. */
  reason: 'auto' | 'allowlist' | 'user' | 'timeout' | 'rejected';
  outcome?:
    | 'allowed'
    | 'user-denied'
    | 'timed-out'
    | 'cancelled'
    | 'policy-denied'
    | 'unavailable'
    | 'needs-authorization'
    | 'identity-conflict';
  detail?: string;
  decision?: PermissionDecision;
  authorizedExecution?: AuthorizedExecution;
  authorizationClaims?: AuthorizedExecutionClaims;
}

export interface ApprovalResolution {
  sessionId: string;
  runId: string;
  toolCallId: string;
  status: 'approved' | 'rejected';
  reason:
    'auto' | 'user' | 'user-denied' | 'timeout' | 'cancelled' | 'policy-denied' | 'unavailable';
  action?: PromptResolutionAction;
}

export interface ApprovalOwnerContext {
  /** Execution run identity, never a tool-call identity. */
  runId: string;
  requestId?: string;
  toolCallId?: string;
  workspaceRoot?: string;
  source?: PermissionRequest['source'];
  environment?: PermissionRequest['environment'];
  /** Trusted main-process identities for an unattended owner. */
  projectId?: string;
  automationId?: string;
  additionalTargets?: PermissionTarget[];
  /** Objective main-process facts; renderer/model input is never authoritative here. */
  surfaceFacts?: TrustedPermissionSurfaceFacts;
  /** Root presentation owner for a delegated child. */
  presentationSessionId?: string;
  /** Main-process-only run identity used by deny-stop. Never exposed in approval payloads. */
  cancellationOwner?: {
    kind: 'root' | 'subagent';
    sessionId: string;
    runId: string;
  };
}

export interface PermissionEnginePort {
  evaluate(request: PermissionRequest): Promise<PermissionDecision>;
  resolvePrompt(
    request: PermissionRequest,
    resolution: { action: PromptResolutionAction }
  ): Promise<PermissionDecision>;
  setProfile?(profile: { runMode: PermissionRunMode }): unknown;
  getProfile?(): PolicyProfile;
}

export interface OwnerRunCancellationResult {
  ok: boolean;
  cancelled: boolean;
  reason?: string;
}

export interface ApprovalManagerOptions {
  permissionEngine?: PermissionEnginePort;
  authorizationIssuer?: AuthorizedExecutionIssuer;
  cancelOwnerRun?: (owner: {
    kind: 'root' | 'subagent';
    sessionId: string;
    runId: string;
  }) => void | OwnerRunCancellationResult | Promise<void | OwnerRunCancellationResult>;
  sendToSession?: (
    sessionId: string,
    channel: string,
    payload: PendingToolCall | ApprovalResolution
  ) => { delivered: number };
  onApprovalPending?: (call: PendingToolCall) => void;
  onApprovalResolved?: (call: PendingToolCall, resolution: ApprovalResolution) => void;
}

interface PendingResolver {
  request: PermissionRequest;
  input: unknown;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort: () => void;
  resolve: (decision: ApprovalDecision) => void;
  cancellationOwner: {
    kind: 'root' | 'subagent';
    sessionId: string;
    runId: string;
  };
}

interface PruneTimer {
  generation: number;
  timer: ReturnType<typeof setTimeout>;
}

export type ApprovalManagerResolution =
  ApprovalQueueResolution | { outcome: 'resolution-failed' | 'owner-run-mismatch'; error: string };

const PRUNE_DELAY_MS = 60_000;
function legacyPolicyFor(runMode: PermissionRunMode): ToolPermissionPolicy {
  return {
    ...DEFAULT_PERMISSION_POLICY,
    runMode,
  };
}

function stringField(input: unknown, key: string): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function toolRisk(decision: PermissionDecision, fallback: ToolRisk): ToolRisk {
  return decision.risk === 'hardline' ? 'dangerous' : (decision.risk ?? fallback);
}

export class ApprovalManager {
  private readonly toolCalls = new Map<string, PendingToolCall>();
  private readonly queue = new ApprovalQueue();
  private readonly pendingResolvers = new Map<string, PendingResolver>();
  private readonly pruneTimers = new Map<string, PruneTimer>();
  private readonly callGenerations = new Map<string, number>();
  private readonly resolutionsInFlight = new Map<string, Promise<ApprovalManagerResolution>>();
  private readonly permissionEngine: PermissionEnginePort;
  private readonly authorizationIssuer: AuthorizedExecutionIssuer;
  private cancelOwnerRun?: ApprovalManagerOptions['cancelOwnerRun'];
  private currentWindow: BrowserWindow | null = null;
  private activeSessionId: string | null = null;
  private nextCallGeneration = 1;

  constructor(private readonly options: ApprovalManagerOptions = {}) {
    this.permissionEngine = options.permissionEngine ?? new NewCcPermissionEngine();
    this.authorizationIssuer =
      options.authorizationIssuer ?? createAuthorizedExecutionAuthority().issuer;
    this.cancelOwnerRun = options.cancelOwnerRun;
  }

  setWindow(win: BrowserWindow | null): void {
    // Retained for composition compatibility. Delivery remains owner-registry scoped.
    this.currentWindow = win;
  }

  setActiveSessionId(sessionId: string | null): void {
    this.activeSessionId = sessionId;
  }

  getActiveSessionId(): string | null {
    return this.activeSessionId;
  }

  getPermissionPolicy(): ToolPermissionPolicy {
    return legacyPolicyFor(this.currentRunMode());
  }

  private currentRunMode(): PermissionRunMode {
    return this.permissionEngine.getProfile?.().runMode ?? 'standard';
  }

  setOwnerRunCancellationPort(port: ApprovalManagerOptions['cancelOwnerRun']): void {
    this.cancelOwnerRun = port;
  }

  requestApproval(sessionId: string, toolName: string, input: unknown): Promise<boolean> {
    return this.requestApprovalDetailed(sessionId, toolName, input).then(
      (result) => result.approved
    );
  }

  async requestApprovalDetailed(
    sessionId: string,
    toolName: string,
    input: unknown,
    forcedRisk?: { risk: ToolRisk; category: ToolRiskCategory; reason: string },
    signal?: AbortSignal,
    owner: ApprovalOwnerContext = { runId: sessionId }
  ): Promise<ApprovalDecision> {
    const toolCallId =
      owner.toolCallId ?? `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    if (this.hasApprovalIdentity(toolCallId)) return this.identityConflictDecision();
    const risk = forcedRisk ?? classifyRisk(toolName, input);
    const adapted = adaptToolPermissionSurface({
      toolName,
      input,
      workspaceRoot: owner.workspaceRoot,
      riskCategory: risk.category,
      additionalTargets: owner.additionalTargets,
      facts: owner.surfaceFacts,
    });
    const profile = this.permissionEngine.getProfile?.();
    const request: PermissionRequest = {
      requestId: owner.requestId ?? `permission-${toolCallId}`,
      sessionId,
      runId: owner.runId,
      toolCallId,
      surface: adapted.surface,
      action: adapted.action,
      targets: adapted.targets,
      source: owner.source ?? 'interactive',
      environment: owner.environment ?? 'local',
      runMode: this.currentRunMode(),
      ...(owner.workspaceRoot ? { workspaceRoot: owner.workspaceRoot } : {}),
      ...(owner.projectId ? { projectId: owner.projectId } : {}),
      ...(owner.automationId ? { automationId: owner.automationId } : {}),
      ...(profile
        ? {
            policyVersion: profile.version,
            policyFingerprint: permissionPolicyFingerprint(profile),
          }
        : {}),
      networkOrigins: adapted.networkOrigins,
      ...(adapted.command ? { command: adapted.command } : {}),
      toolName,
    };
    const decision = await this.permissionEngine.evaluate(request);
    if (this.hasApprovalIdentity(toolCallId)) return this.identityConflictDecision();
    const call: PendingToolCall = {
      requestId: request.requestId,
      sessionId,
      runId: owner.runId,
      toolCallId,
      toolName,
      input,
      risk: toolRisk(decision, risk.risk),
      riskCategory: risk.category,
      riskReason: decision.reason,
      action: request.action,
      cwd: request.command?.cwd ?? stringField(input, 'cwd'),
      ...(request.workspaceRoot ? { workspaceRoot: request.workspaceRoot } : {}),
      targets: request.targets,
      ruleId: decision.ruleId,
      decisionSource: decision.decisionSource,
      ...(decision.decisionSource === 'smart-review' ? { smartReviewReason: decision.reason } : {}),
      status:
        decision.decision === 'allow'
          ? 'approved'
          : decision.decision === 'prompt'
            ? 'pending'
            : 'rejected',
      ...(decision.decision === 'deny' || decision.decision === 'unavailable'
        ? { error: decision.reason }
        : {}),
    };
    if (decision.decision === 'allow') {
      this.storeCall(toolCallId, call);
      this.schedulePrune(toolCallId);
      const authorization = this.issueAuthorization(request, decision, input);
      return {
        approved: true,
        reason: decision.decisionSource === 'grant' ? 'allowlist' : 'auto',
        outcome: 'allowed',
        decision,
        ...authorization,
      };
    }
    if (decision.decision === 'deny' || decision.decision === 'unavailable') {
      this.storeCall(toolCallId, call);
      this.schedulePrune(toolCallId);
      return {
        approved: false,
        reason: 'rejected',
        outcome: decision.decision === 'deny' ? 'policy-denied' : 'unavailable',
        detail: decision.reason,
        decision,
      };
    }
    if (signal?.aborted) {
      this.storeCall(toolCallId, call);
      call.status = 'rejected';
      call.error = 'Run cancelled';
      this.schedulePrune(toolCallId);
      return { approved: false, reason: 'rejected', outcome: 'cancelled' };
    }
    if (request.source === 'automation') {
      this.storeCall(toolCallId, call);
      call.status = 'rejected';
      call.error = 'Scheduled execution needs an exact active unattended authorization.';
      this.schedulePrune(toolCallId);
      return {
        approved: false,
        reason: 'rejected',
        outcome: 'needs-authorization',
        detail: `needs-authorization:${decision.ruleId}`,
        decision,
      };
    }

    const enqueue = this.queue.enqueue({
      requestId: request.requestId,
      sessionId,
      runId: owner.runId,
      toolCallId,
      toolName,
      input,
      action: request.action,
      ...(call.cwd ? { cwd: call.cwd } : {}),
      targets: request.targets,
      ruleId: decision.ruleId,
      risk: decision.risk,
      reason: decision.reason,
      decisionSource: decision.decisionSource,
      ...(call.smartReviewReason ? { smartReviewReason: call.smartReviewReason } : {}),
    });
    if (enqueue.outcome === 'duplicate') return this.identityConflictDecision();
    this.storeCall(toolCallId, call);

    return new Promise<ApprovalDecision>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const onAbort = () => this.finishWithoutUser(toolCallId, 'cancelled');
      const cleanupAbort = () => signal?.removeEventListener('abort', onAbort);
      timer = setTimeout(
        () => this.finishWithoutUser(toolCallId, 'timed-out'),
        approvalTimeoutMs(call.risk)
      );
      this.pendingResolvers.set(toolCallId, {
        request,
        input,
        timer,
        cleanupAbort,
        resolve,
        cancellationOwner: owner.cancellationOwner ?? {
          kind: 'root',
          sessionId,
          runId: owner.runId,
        },
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      else this.deliverApprovalRequest(call);
    });
  }

  resolveApproval(
    toolCallId: string,
    action: PromptResolutionAction
  ): Promise<ApprovalManagerResolution> {
    const existing = this.resolutionsInFlight.get(toolCallId);
    if (existing) return existing;
    if (!this.queue.isPending(toolCallId)) {
      return Promise.resolve(this.queue.resolve(toolCallId, { action }));
    }
    const operation = this.resolveApprovalOnce(toolCallId, action).finally(() => {
      this.resolutionsInFlight.delete(toolCallId);
    });
    this.resolutionsInFlight.set(toolCallId, operation);
    return operation;
  }

  private async resolveApprovalOnce(
    toolCallId: string,
    action: PromptResolutionAction
  ): Promise<ApprovalManagerResolution> {
    const pending = this.pendingResolvers.get(toolCallId);
    const call = this.toolCalls.get(toolCallId);
    if (!pending || !call) return this.queue.resolve(toolCallId, { action });
    const claim = this.queue.beginResolution(toolCallId);
    if (claim.outcome !== 'claimed') return claim;
    let decision: PermissionDecision;
    try {
      decision = await this.permissionEngine.resolvePrompt(pending.request, { action });
      if (!decision || typeof decision !== 'object' || !('decision' in decision)) {
        throw new Error('Permission engine returned an invalid prompt resolution.');
      }
    } catch (error) {
      return this.releaseFailedResolution(
        toolCallId,
        pending,
        call,
        error instanceof Error ? error.message : String(error)
      );
    }
    if (decision.decision === 'prompt') {
      return this.releaseFailedResolution(toolCallId, pending, call, decision.reason);
    }
    const deferredCancellation = this.queue.finishDeferredCancellation(toolCallId);
    if (deferredCancellation?.outcome === 'cancelled') {
      this.settleWithoutUser(toolCallId, pending, call, 'cancelled');
      return deferredCancellation;
    }
    const resolution = this.queue.resolve(toolCallId, { action });
    if (resolution.outcome === 'already-resolved' || resolution.outcome === 'not-found')
      return resolution;
    clearTimeout(pending.timer);
    pending.cleanupAbort();
    this.pendingResolvers.delete(toolCallId);
    const approved = decision.decision === 'allow';
    call.status = approved ? 'approved' : 'rejected';
    if (!approved) call.error = decision.reason;
    this.deliverApprovalResolution(
      call,
      approved ? 'approved' : 'rejected',
      approved ? 'user' : 'user-denied',
      action
    );
    pending.resolve({
      approved,
      reason: approved ? 'user' : 'rejected',
      outcome: approved ? 'allowed' : 'user-denied',
      decision,
      ...(approved ? this.issueAuthorization(pending.request, decision, pending.input) : {}),
    });
    if (action === 'deny-stop') {
      const cancellation = await this.cancelOwnerRun?.(pending.cancellationOwner);
      if (cancellation && cancellation.reason === 'run-mismatch') {
        this.schedulePrune(toolCallId);
        return {
          outcome: 'owner-run-mismatch',
          error: 'The owning run is no longer active.',
        };
      }
    }
    this.schedulePrune(toolCallId);
    return resolution;
  }

  private issueAuthorization(
    request: PermissionRequest,
    decision: PermissionDecision,
    input: unknown
  ): Pick<ApprovalDecision, 'authorizedExecution' | 'authorizationClaims'> {
    const authorizationClaims: AuthorizedExecutionClaims = {
      requestId: request.requestId,
      toolCallId: request.toolCallId,
      runId: request.runId,
      normalizedRuleKey: decision.normalizedRuleKey ?? decision.ruleId,
      policyFingerprint:
        decision.policyFingerprint ??
        JSON.stringify({
          runMode: request.runMode,
          source: request.source,
          environment: request.environment,
        }),
      requestFingerprint: authorizationRequestFingerprint(request, input),
    };
    return {
      authorizationClaims,
      authorizedExecution: this.authorizationIssuer.issue(authorizationClaims),
    };
  }

  private finishWithoutUser(toolCallId: string, outcome: 'timed-out' | 'cancelled'): void {
    const pending = this.pendingResolvers.get(toolCallId);
    const call = this.toolCalls.get(toolCallId);
    if (!pending || !call) return;
    const resolution =
      outcome === 'timed-out' ? this.queue.timeout(toolCallId) : this.queue.cancel(toolCallId);
    if (resolution.outcome !== outcome) return;
    this.settleWithoutUser(toolCallId, pending, call, outcome);
  }

  private releaseFailedResolution(
    toolCallId: string,
    pending: PendingResolver,
    call: PendingToolCall,
    error: string
  ): ApprovalManagerResolution {
    const deferred = this.queue.releaseResolution(toolCallId);
    if (deferred?.outcome === 'timed-out' || deferred?.outcome === 'cancelled') {
      this.settleWithoutUser(toolCallId, pending, call, deferred.outcome);
      return deferred;
    }
    call.error = error;
    return { outcome: 'resolution-failed', error };
  }

  private settleWithoutUser(
    toolCallId: string,
    pending: PendingResolver,
    call: PendingToolCall,
    outcome: 'timed-out' | 'cancelled'
  ): void {
    clearTimeout(pending.timer);
    pending.cleanupAbort();
    this.pendingResolvers.delete(toolCallId);
    call.status = 'rejected';
    call.error = outcome === 'timed-out' ? 'Approval timeout' : 'Run cancelled';
    this.deliverApprovalResolution(
      call,
      'rejected',
      outcome === 'timed-out' ? 'timeout' : 'cancelled'
    );
    pending.resolve({
      approved: false,
      reason: outcome === 'timed-out' ? 'timeout' : 'rejected',
      outcome,
    });
    this.schedulePrune(toolCallId);
  }

  private deliverApprovalRequest(call: PendingToolCall): void {
    try {
      this.options.onApprovalPending?.(call);
    } catch {
      // Durable attention is best-effort.
    }
    try {
      this.options.sendToSession?.(call.sessionId, 'tool:request-approval', call);
    } catch {
      // Keep pending until timeout/cancellation when delivery fails.
    }
  }

  private deliverApprovalResolution(
    call: PendingToolCall,
    status: ApprovalResolution['status'],
    reason: ApprovalResolution['reason'],
    action?: PromptResolutionAction
  ): void {
    const payload: ApprovalResolution = {
      sessionId: call.sessionId,
      runId: call.runId ?? call.sessionId,
      toolCallId: call.toolCallId,
      status,
      reason,
      ...(action ? { action } : {}),
    };
    try {
      this.options.onApprovalResolved?.(call, payload);
    } catch {
      // Attention projection does not change the terminal result.
    }
    try {
      this.options.sendToSession?.(call.sessionId, 'tool:approval-resolved', payload);
    } catch {
      // Renderer delivery is best-effort.
    }
  }

  private schedulePrune(toolCallId: string): void {
    const generation = this.callGenerations.get(toolCallId);
    if (generation === undefined) return;
    const existing = this.pruneTimers.get(toolCallId);
    if (existing?.generation === generation) return;
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      const scheduled = this.pruneTimers.get(toolCallId);
      if (!scheduled || scheduled.timer !== timer) return;
      this.pruneTimers.delete(toolCallId);
      if (this.callGenerations.get(toolCallId) !== generation) return;
      this.toolCalls.delete(toolCallId);
      this.pendingResolvers.delete(toolCallId);
      this.callGenerations.delete(toolCallId);
      this.queue.prune(toolCallId);
    }, PRUNE_DELAY_MS);
    this.pruneTimers.set(toolCallId, { generation, timer });
  }

  clearAll(): void {
    for (const { timer } of this.pruneTimers.values()) clearTimeout(timer);
    for (const pending of this.pendingResolvers.values()) {
      clearTimeout(pending.timer);
      pending.cleanupAbort();
    }
    this.pruneTimers.clear();
    this.pendingResolvers.clear();
    this.resolutionsInFlight.clear();
    this.toolCalls.clear();
    this.callGenerations.clear();
    this.queue.clear();
  }

  /**
   * Clear every pending approval owned by `sessionId`. Approvals owned by
   * other sessions are preserved. The call also rejects the in-flight
   * promises so any awaiting tool invocation resolves as `cancelled`.
   *
   * Returns the number of cleared pending approvals.
   */
  clearAllForSession(sessionId: string): number {
    const removedToolCallIds = this.queue.clearForSession(sessionId);
    if (removedToolCallIds.length === 0) {
      return 0;
    }
    for (const toolCallId of removedToolCallIds) {
      const pending = this.pendingResolvers.get(toolCallId);
      if (pending) {
        clearTimeout(pending.timer);
        pending.cleanupAbort();
        pending.resolve({
          approved: false,
          reason: 'rejected',
          outcome: 'cancelled',
          detail: 'session-cleared',
        });
      }
      const call = this.toolCalls.get(toolCallId);
      if (call) {
        call.status = 'rejected';
        call.error = 'Session cleared by turn termination';
        this.deliverApprovalResolution(call, 'rejected', 'cancelled');
      }
      const timer = this.pruneTimers.get(toolCallId);
      if (timer) {
        clearTimeout(timer.timer);
        this.pruneTimers.delete(toolCallId);
      }
      this.resolutionsInFlight.delete(toolCallId);
      this.toolCalls.delete(toolCallId);
      this.callGenerations.delete(toolCallId);
    }
    return removedToolCallIds.length;
  }

  getPendingCalls(): PendingToolCall[] {
    return this.queue.pendingAll().flatMap((entry) => {
      const call = this.toolCalls.get(entry.toolCallId);
      return call ? [call] : [];
    });
  }

  getCall(toolCallId: string): PendingToolCall | undefined {
    return this.toolCalls.get(toolCallId);
  }

  setCall(toolCallId: string, call: PendingToolCall): void {
    this.storeCall(toolCallId, call);
  }

  getActiveSessionIdValue(): string | null {
    return this.activeSessionId;
  }

  private hasApprovalIdentity(toolCallId: string): boolean {
    return (
      this.toolCalls.has(toolCallId) ||
      this.queue.get(toolCallId) !== undefined ||
      this.pendingResolvers.has(toolCallId) ||
      this.resolutionsInFlight.has(toolCallId)
    );
  }

  private identityConflictDecision(): ApprovalDecision {
    return {
      approved: false,
      reason: 'rejected',
      outcome: 'identity-conflict',
      detail: 'approval-identity-conflict',
    };
  }

  private storeCall(toolCallId: string, call: PendingToolCall): void {
    this.toolCalls.set(toolCallId, call);
    this.callGenerations.set(toolCallId, this.nextCallGeneration++);
  }
}

function authorizationRequestFingerprint(request: PermissionRequest, input: unknown): string {
  const toolName = request.toolName ?? request.surface;
  if (toolName === 'shell.run' && input && typeof input === 'object' && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    const cwdValue = typeof record.cwd === 'string' && record.cwd.trim() ? record.cwd.trim() : '';
    const cwd = cwdValue
      ? path.resolve(request.workspaceRoot ?? process.cwd(), cwdValue)
      : process.cwd();
    const env =
      record.env && typeof record.env === 'object' && !Array.isArray(record.env)
        ? (record.env as Record<string, string>)
        : undefined;
    return commandExecutionFingerprint(
      toolName,
      String(record.command ?? ''),
      cwd,
      env,
      request.workspaceRoot ?? cwd
    );
  }
  return permissionRequestFingerprint(toolName, input, request.workspaceRoot);
}
