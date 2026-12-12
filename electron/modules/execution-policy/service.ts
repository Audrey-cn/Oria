import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { recordDecision, type PermissionAuditStore } from './audit-recorder';
import { classifyRecoverableRisk } from './dangerous-rules';
import { evaluateHardline } from './hardline-guard';
import {
  InMemoryPermissionGrantStore,
  matchGrant,
  targetKeysFor,
  type PermissionGrant,
  type PermissionGrantStore,
} from './permission-grants';
import { normalizeRequest, resolveCapability, type CapabilityResolver } from './request-normalizer';
import {
  runSmartReview,
  type SmartReviewEvaluator,
  type SmartReviewResult,
} from './smart-reviewer';
import { compileUserDenyRules, matchUserDenyRule } from './user-deny-policy';
import type {
  CompiledUserDenyRule,
  PermissionDecision,
  PermissionRequest,
  PermissionRisk,
  PermissionRunMode,
  PermissionSource,
  PolicyProfile,
  RiskClassification,
  UserDenyRule,
} from './types';

export const NEW_CC_PERMISSION_POLICY_VERSION = 'newcc-permission-v1';

export const permissionEvaluationStages = [
  normalizeRequest,
  resolveCapability,
  evaluateHardline,
  matchUserDenyRule,
  matchGrant,
  applyRunMode,
  runSmartReview,
] as const;

export interface PolicyAcknowledgement {
  runMode: PermissionRunMode;
  policyVersion: string;
  profile: PolicyProfile;
}

export interface PolicyProfileInput {
  runMode: PermissionRunMode;
  source?: PermissionSource;
  environment?: PermissionRequest['environment'];
}

export type PromptResolutionAction =
  'allow-once' | 'allow-session' | 'allow-always' | 'deny-continue' | 'deny-stop';

export interface PromptResolution {
  action: PromptResolutionAction;
}

export interface NewCcPermissionEngineOptions {
  grantStore?: PermissionGrantStore;
  auditStore?: PermissionAuditStore;
  capabilityResolver?: CapabilityResolver;
  smartReviewEvaluator?: SmartReviewEvaluator;
  userDenyRules?: readonly UserDenyRule[];
  onOperationalError?: (error: Error) => void;
}

interface EvaluationFacts {
  risk: RiskClassification;
  grant?: PermissionGrant;
  reviewerOutcome?: SmartReviewResult;
}

const PROMPT_RESOLUTION_ACTIONS = new Set<PromptResolutionAction>([
  'allow-once',
  'allow-session',
  'allow-always',
  'deny-continue',
  'deny-stop',
]);
const PERMISSION_SURFACES = new Set<PermissionRequest['surface']>([
  'shell',
  'file',
  'network',
  'browser',
  'desktop',
  'mcp',
  'subagent',
]);

const noOpAuditStore: PermissionAuditStore = {
  recordDecision: async (audit) => audit,
};

function compileProfile(input: PolicyProfileInput): PolicyProfile {
  const source = input.source ?? 'interactive';
  const environment = input.environment ?? 'local';
  return Object.freeze({
    version: NEW_CC_PERMISSION_POLICY_VERSION,
    runMode: input.runMode,
    source,
    environment,
    allowRecoverableWithoutPrompt: input.runMode === 'free' || input.runMode === 'full-auto',
    requireApprovalForEffects: input.runMode === 'strict',
    smartReviewEnabled: input.runMode === 'standard',
    requireDurableGrantForUnattended: source === 'automation' && input.runMode !== 'full-auto',
  });
}

export function permissionPolicyFingerprint(profile: PolicyProfile): string {
  return JSON.stringify({
    version: profile.version,
    runMode: profile.runMode,
    source: profile.source,
    environment: profile.environment,
  });
}

function isOutsideWorkspace(candidate: string, workspaceRoot: string): boolean {
  if (!candidate || /^(?:[a-z]+:)?\/\//i.test(candidate)) return false;
  candidate = candidate.slice(candidate.indexOf('=') + 1);
  if (candidate === '~' || candidate.startsWith('~/') || /\$|`/.test(candidate)) return true;
  if (path.win32.isAbsolute(candidate) && !path.isAbsolute(candidate)) {
    if (!path.win32.isAbsolute(workspaceRoot)) return true;
    const relative = path.win32.relative(
      path.win32.resolve(workspaceRoot),
      path.win32.resolve(candidate)
    );
    return relative === '..' || relative.startsWith('..\\') || path.win32.isAbsolute(relative);
  }
  if (!path.isAbsolute(candidate) && candidate !== '..' && !/[\\/]/.test(candidate)) {
    return false;
  }
  const root = path.resolve(workspaceRoot);
  const resolved = path.isAbsolute(candidate)
    ? path.resolve(candidate)
    : path.resolve(root, candidate);
  const relativePath = path.relative(root, resolved);
  return (
    relativePath === '..' ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  );
}

function expandsWorkspace(request: PermissionRequest): boolean {
  if (!request.workspaceRoot) return false;
  if (
    request.targets.some(
      (target) =>
        target.kind === 'path' && isOutsideWorkspace(target.normalizedValue, request.workspaceRoot!)
    )
  ) {
    return true;
  }
  if (!request.command) return false;
  const candidates = [
    ...(request.command.cwd ? [request.command.cwd] : []),
    ...(request.command.source.match(/\b[A-Za-z]:[\\/][^\s"'|;&]+/g) ?? []),
    ...request.command.segments.flatMap((segment) => segment.argv.slice(1)),
    ...request.command.redirects.map((redirect) => redirect.target),
  ];
  return candidates.some((candidate) => isOutsideWorkspace(candidate, request.workspaceRoot!));
}

function workspaceExpansionRisk(): RiskClassification {
  return {
    risk: 'cautious',
    ruleId: 'risk.workspace-expansion',
    reason: 'Request expands access beyond the active workspace.',
    recoverable: true,
  };
}

export function classifyPermissionRisk(request: PermissionRequest): RiskClassification {
  if (request.surface === 'shell' && request.command) {
    const commandRisk = classifyRecoverableRisk(request.command);
    return commandRisk.risk === 'safe' && expandsWorkspace(request)
      ? workspaceExpansionRisk()
      : commandRisk;
  }
  const action = request.action.toLocaleLowerCase('en-US');
  const safeActions = new Set([
    'read',
    'list',
    'stat',
    'inspect',
    'describe',
    'exists',
    'metadata',
  ]);
  const safeTargets = request.targets.every(
    (target) => target.access === undefined || target.access === 'read'
  );
  if (safeActions.has(action) && safeTargets) {
    if (expandsWorkspace(request)) return workspaceExpansionRisk();
    return {
      risk: 'safe',
      ruleId: 'risk.safe-read',
      reason: 'Request only reads safe metadata.',
      recoverable: true,
    };
  }
  const dangerousActions = new Set(['delete', 'remove', 'execute', 'control', 'install', 'revoke']);
  return {
    risk: dangerousActions.has(action) ? 'dangerous' : 'cautious',
    ruleId: dangerousActions.has(action) ? 'risk.effectful-action' : 'risk.external-effect',
    reason: 'Request may change state or affect an external capability.',
    recoverable: true,
  };
}

function capabilityDecision(
  result: Awaited<ReturnType<typeof resolveCapability>>
): PermissionDecision {
  return {
    decision: 'unavailable',
    ruleId: result.ruleId,
    risk: 'safe',
    reason: result.reason,
    decisionSource: 'capability',
    recoverable: Boolean(result.recoveryAction),
    ...(result.recoveryAction ? { recoveryAction: result.recoveryAction } : {}),
  };
}

function promptDecision(
  ruleId: string,
  reason: string,
  risk: PermissionRisk,
  source: PermissionDecision['decisionSource']
): PermissionDecision {
  return {
    decision: 'prompt',
    ruleId,
    risk,
    reason,
    decisionSource: source,
    recoverable: true,
    recoveryAction: 'request-approval',
  };
}

export function applyRunMode(
  request: PermissionRequest,
  risk: RiskClassification
): PermissionDecision | null {
  if (request.runMode === 'full-auto') {
    return {
      decision: 'allow',
      ruleId: 'mode.full-auto',
      risk: risk.risk,
      reason: 'Confirmed Full Auto runs without approval or risk interception.',
      decisionSource: 'mode',
      recoverable: true,
    };
  }
  const safeRead =
    risk.risk === 'safe' &&
    request.surface === 'file' &&
    request.targets.every((target) => target.access === undefined || target.access === 'read');
  if (safeRead) {
    return {
      decision: 'allow',
      ruleId: `mode.${request.runMode}.safe-read`,
      risk: 'safe',
      reason: 'Safe metadata reads are allowed in this mode.',
      decisionSource: 'mode',
      recoverable: true,
    };
  }
  if (request.source === 'automation') {
    return promptDecision(
      'mode.unattended-grant-required',
      'Unattended effects require a matching durable grant.',
      risk.risk,
      'mode'
    );
  }
  if (request.runMode === 'free') {
    return {
      decision: 'allow',
      ruleId: 'mode.free',
      risk: risk.risk,
      reason: 'Full access allows recoverable actions.',
      decisionSource: 'mode',
      recoverable: true,
    };
  }
  if (request.runMode === 'strict') {
    return promptDecision(
      'mode.strict',
      'Strict mode requires approval for effectful actions.',
      risk.risk,
      'mode'
    );
  }
  if (expandsWorkspace(request)) {
    return promptDecision(
      'mode.standard.workspace-expansion',
      'Access outside the workspace requires approval.',
      risk.risk,
      'mode'
    );
  }
  if (risk.risk === 'dangerous') {
    return promptDecision(
      'mode.standard.risky-action',
      'Risky actions require approval.',
      risk.risk,
      'mode'
    );
  }
  if (request.surface === 'shell' && request.workspaceRoot && risk.ruleId === 'risk.file-write') {
    return {
      decision: 'allow',
      ruleId: 'mode.standard.workspace-write',
      risk: risk.risk,
      reason: 'Balanced mode allows bounded workspace shell writes.',
      decisionSource: 'mode',
      recoverable: true,
    };
  }
  if (
    request.surface === 'file' &&
    request.workspaceRoot &&
    ['write', 'edit', 'patch', 'create', 'update'].includes(request.action.toLowerCase()) &&
    request.targets.length > 0 &&
    request.targets.every((target) => target.kind === 'path')
  ) {
    return {
      decision: 'allow',
      ruleId: 'mode.standard.workspace-write',
      risk: risk.risk,
      reason: 'Balanced mode allows routine workspace file writes.',
      decisionSource: 'mode',
      recoverable: true,
    };
  }
  if (risk.risk === 'safe') {
    return {
      decision: 'allow',
      ruleId: 'mode.standard.safe',
      risk: 'safe',
      reason: 'Standard mode allows safe actions.',
      decisionSource: 'mode',
      recoverable: true,
    };
  }
  return null;
}

function smartReviewDecision(
  result: SmartReviewResult,
  risk: RiskClassification
): PermissionDecision {
  if (result.outcome === 'approved') {
    return {
      decision: 'allow',
      ruleId: 'smart-review.high-confidence-approve',
      risk: risk.risk,
      reason: result.reason,
      decisionSource: 'smart-review',
      recoverable: true,
    };
  }
  return promptDecision(`smart-review.${result.outcome}`, result.reason, risk.risk, 'smart-review');
}

function grantDecision(grant: PermissionGrant, risk: RiskClassification): PermissionDecision {
  return {
    decision: 'allow',
    ruleId: `grant.${grant.scope}`,
    risk: risk.risk,
    reason: 'An exact active permission grant covers this request.',
    decisionSource: 'grant',
    ...(grant.scope === 'unattended' ? {} : { grantScope: grant.scope }),
    recoverable: false,
  };
}

function grantRequest(request: PermissionRequest, risk: RiskClassification): PermissionRequest {
  return Object.assign({}, request, { ruleKey: risk.ruleId });
}

function permissionGrantFor(
  request: PermissionRequest,
  risk: RiskClassification,
  scope: Exclude<PermissionGrant['scope'], 'unattended'>,
  policyVersion: string
): PermissionGrant | null {
  const targetKeys = targetKeysFor(request);
  if (!targetKeys) return null;
  return {
    id: `permission-grant-${randomUUID()}`,
    scope,
    ...(scope === 'once' ? { requestId: request.requestId, toolCallId: request.toolCallId } : {}),
    ...(scope === 'session' ? { sessionId: request.sessionId, runId: request.runId } : {}),
    surfaces: [request.surface],
    ruleKey: risk.ruleId,
    targetKeys,
    networkOrigins: request.targets
      .filter((target) => target.kind === 'url')
      .flatMap((target) => {
        try {
          return [new URL(target.normalizedValue).origin];
        } catch {
          return [];
        }
      }),
    createdBy: 'user',
    grantedAt: new Date().toISOString(),
    policyVersion,
    policyFingerprint: policyVersion,
  };
}

function resolutionAction(
  value: PromptResolution | PromptResolutionAction
): PromptResolutionAction | null {
  const action = typeof value === 'string' ? value : value?.action;
  return PROMPT_RESOLUTION_ACTIONS.has(action as PromptResolutionAction)
    ? (action as PromptResolutionAction)
    : null;
}

function safeAuditIdentity(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 256 &&
    [...trimmed].every((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint >= 0x20 && codePoint !== 0x7f;
    })
  );
}

function invalidAuditRequest(input: unknown, profile: PolicyProfile): PermissionRequest {
  const candidate =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const hasSafeIdentity =
    safeAuditIdentity(candidate.requestId) &&
    safeAuditIdentity(candidate.sessionId) &&
    safeAuditIdentity(candidate.runId) &&
    safeAuditIdentity(candidate.toolCallId);
  const surface = PERMISSION_SURFACES.has(candidate.surface as PermissionRequest['surface'])
    ? (candidate.surface as PermissionRequest['surface'])
    : 'subagent';
  return {
    requestId: hasSafeIdentity ? (candidate.requestId as string).trim() : 'invalid-request',
    sessionId: hasSafeIdentity ? (candidate.sessionId as string).trim() : 'invalid-session',
    runId: hasSafeIdentity ? (candidate.runId as string).trim() : 'invalid-run',
    toolCallId: hasSafeIdentity ? (candidate.toolCallId as string).trim() : 'invalid-tool-call',
    surface,
    action:
      hasSafeIdentity && safeAuditIdentity(candidate.action)
        ? (candidate.action as string).trim()
        : 'invalid-request',
    targets: [],
    source: profile.source,
    environment: profile.environment,
    runMode: profile.runMode,
  };
}

function authoritativeRequest(
  request: PermissionRequest,
  profile: PolicyProfile
): PermissionRequest {
  return {
    ...request,
    runMode: profile.runMode,
  };
}

function pendingKey(request: PermissionRequest): string {
  return JSON.stringify([request.requestId, request.sessionId, request.runId, request.toolCallId]);
}

function fingerprintMetadata(
  metadata: PermissionRequest['targets'][number]['metadata']
): Record<string, string | number | boolean> | undefined {
  if (!metadata) return undefined;
  return Object.fromEntries(
    Object.entries(metadata).sort(([left], [right]) => left.localeCompare(right))
  );
}

function pendingFingerprint(request: PermissionRequest, policyVersion: string): string {
  return JSON.stringify({
    policyVersion,
    surface: request.surface,
    action: request.action,
    targets: request.targets.map((target) => ({
      kind: target.kind,
      normalizedValue: target.normalizedValue,
      access: target.access,
      metadata: fingerprintMetadata(target.metadata),
    })),
    source: request.source,
    environment: request.environment,
    runMode: request.runMode,
    workspaceRoot: request.workspaceRoot,
    toolName: request.toolName,
    command: request.command
      ? {
          sourceKind: request.command.sourceKind,
          display: request.command.redactedDisplay,
          cwd: request.command.cwd,
        }
      : undefined,
  });
}

function promptNotPending(risk: PermissionRisk): PermissionDecision {
  return {
    decision: 'deny',
    ruleId: 'user.prompt-not-pending',
    risk,
    reason: 'No matching unresolved permission prompt exists.',
    decisionSource: 'user',
    recoverable: false,
  };
}

function invalidResolution(risk: PermissionRisk): PermissionDecision {
  return {
    decision: 'deny',
    ruleId: 'user.invalid-resolution',
    risk,
    reason: 'Permission prompt resolution action is invalid.',
    decisionSource: 'user',
    recoverable: false,
  };
}

export class NewCcPermissionEngine {
  private readonly grantStore: PermissionGrantStore;
  private readonly auditStore: PermissionAuditStore;
  private readonly capabilityResolver?: CapabilityResolver;
  private readonly smartReviewEvaluator?: SmartReviewEvaluator;
  private readonly userDenyRules: readonly CompiledUserDenyRule[];
  private readonly onOperationalError?: (error: Error) => void;
  private readonly pendingPrompts = new Map<string, string>();
  private profile: PolicyProfile;

  constructor(options: NewCcPermissionEngineOptions = {}) {
    if ('executor' in (options as Record<string, unknown>)) {
      throw new Error('NewCcPermissionEngine cannot accept or call an executor.');
    }
    this.grantStore = options.grantStore ?? new InMemoryPermissionGrantStore();
    this.auditStore = options.auditStore ?? noOpAuditStore;
    this.capabilityResolver = options.capabilityResolver;
    this.smartReviewEvaluator = options.smartReviewEvaluator;
    this.userDenyRules = compileUserDenyRules(options.userDenyRules ?? []);
    this.onOperationalError = options.onOperationalError;
    this.profile = compileProfile({ runMode: 'standard' });
  }

  setProfile(profile: PolicyProfileInput): PolicyAcknowledgement {
    const compiled = compileProfile(profile);
    this.profile = compiled;
    this.pendingPrompts.clear();
    return {
      runMode: compiled.runMode,
      policyVersion: compiled.version,
      profile: compiled,
    };
  }

  getProfile(): PolicyProfile {
    return this.profile;
  }

  async evaluate(input: unknown): Promise<PermissionDecision> {
    const normalized = normalizeRequest(input);
    if (!normalized.ok) return this.finalizeInvalid(input, normalized.decision);
    const request = authoritativeRequest(normalized.request, this.profile);
    const facts: EvaluationFacts = { risk: classifyPermissionRisk(request) };

    const nonBypassable = await this.nonBypassableDecision(request);
    if (nonBypassable) return this.finalize(request, nonBypassable, facts);

    const strictEffect =
      request.runMode === 'strict' &&
      (request.surface === 'shell' ||
        (request.surface === 'file' && request.targets.some((target) => target.access !== 'read')));
    const grant = strictEffect
      ? null
      : await matchGrant(this.grantStore, grantRequest(request, facts.risk));
    if (grant && (request.source !== 'automation' || grant.scope === 'unattended')) {
      facts.grant = grant;
      return this.finalize(request, grantDecision(grant, facts.risk), facts);
    }

    const mode = applyRunMode(request, facts.risk);
    if (mode) return this.finalize(request, mode, facts);

    const review = await runSmartReview(request, this.smartReviewEvaluator);
    facts.reviewerOutcome = review;
    return this.finalize(request, smartReviewDecision(review, facts.risk), facts);
  }

  async resolvePrompt(
    input: unknown,
    resolution: PromptResolution | PromptResolutionAction
  ): Promise<PermissionDecision> {
    const normalized = normalizeRequest(input);
    if (!normalized.ok) return this.finalizeInvalid(input, normalized.decision);
    const request = authoritativeRequest(normalized.request, this.profile);
    const risk = classifyPermissionRisk(request);
    const facts: EvaluationFacts = { risk };
    const nonBypassable = await this.nonBypassableDecision(request);
    if (nonBypassable) return this.finalize(request, nonBypassable, facts);

    const action = resolutionAction(resolution);
    if (!action) return this.finalize(request, invalidResolution(risk.risk), facts);
    const key = pendingKey(request);
    const expectedFingerprint = this.pendingPrompts.get(key);
    if (
      !expectedFingerprint ||
      expectedFingerprint !== pendingFingerprint(request, this.profile.version)
    ) {
      return this.finalize(request, promptNotPending(risk.risk), facts);
    }
    const allow = action.startsWith('allow-');
    const grantScope =
      action === 'allow-once'
        ? 'once'
        : action === 'allow-session'
          ? 'session'
          : action === 'allow-always'
            ? 'always'
            : undefined;
    let persistedGrantId: string | undefined;
    if (grantScope) {
      const grant = permissionGrantFor(request, risk, grantScope, this.profile.version);
      if (!grant) {
        return this.finalize(
          request,
          promptDecision(
            'grant.invalid-scope',
            'The normalized permission grant scope could not be constructed.',
            risk.risk,
            'user'
          ),
          facts
        );
      }
      try {
        if (grantScope === 'once') {
          // The prompt resolution itself is the sole use. Never persist a
          // second executable authorization that would need later cleanup.
          facts.grant = grant;
        } else {
          facts.grant = await this.grantStore.createGrant(grant);
          persistedGrantId = facts.grant.id;
        }
      } catch (error) {
        this.onOperationalError?.(error instanceof Error ? error : new Error(String(error)));
        return this.finalize(
          request,
          promptDecision(
            'grant.persistence-failed',
            'The permission grant could not be saved. Nothing was executed.',
            risk.risk,
            'user'
          ),
          facts
        );
      }
      if (persistedGrantId) {
        const staleAfterPersistence = await this.nonBypassableDecision(request);
        if (staleAfterPersistence) {
          const rolledBack = await this.revokeGrantAfterStaleResolution(persistedGrantId, facts);
          return this.finalize(
            request,
            rolledBack ? staleAfterPersistence : this.grantRollbackFailure(staleAfterPersistence),
            facts
          );
        }
      }
    }
    this.pendingPrompts.delete(key);
    const decision: PermissionDecision = {
      decision: allow ? 'allow' : 'deny',
      ruleId: `user.${action}`,
      risk: risk.risk,
      reason: allow
        ? 'User approved the permission request.'
        : 'User denied the permission request.',
      decisionSource: 'user',
      ...(grantScope ? { grantScope } : {}),
      recoverable: false,
    };
    const finalized = await this.finalize(request, decision, facts);
    if (finalized.decision !== 'allow') return finalized;
    const staleAfterAudit = await this.nonBypassableDecision(request);
    if (!staleAfterAudit) return finalized;
    if (persistedGrantId) {
      const rolledBack = await this.revokeGrantAfterStaleResolution(persistedGrantId, facts);
      if (!rolledBack) {
        return this.finalize(request, this.grantRollbackFailure(staleAfterAudit), facts);
      }
    }
    return this.finalize(request, staleAfterAudit, facts);
  }

  private async revokeGrantAfterStaleResolution(
    grantId: string,
    facts: EvaluationFacts
  ): Promise<boolean> {
    try {
      const revoked = await this.grantStore.revokeGrant(grantId);
      if (!revoked) throw new Error(`Permission grant ${grantId} rollback was not confirmed.`);
      facts.grant = revoked;
      return true;
    } catch (error) {
      this.onOperationalError?.(error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  private grantRollbackFailure(staleDecision: PermissionDecision): PermissionDecision {
    return {
      decision: 'unavailable',
      ruleId: 'grant.rollback-failed',
      risk: staleDecision.risk,
      reason:
        'The permission owner expired while a saved grant was being rolled back. Authorization was not issued.',
      decisionSource: 'capability',
      recoverable: false,
    };
  }

  private async nonBypassableDecision(
    request: PermissionRequest
  ): Promise<PermissionDecision | null> {
    const capability = await resolveCapability(request, this.capabilityResolver);
    if (!capability.available) return capabilityDecision(capability);
    if (request.runMode === 'full-auto') return null;
    if (request.surface !== 'shell' || !request.command) return null;
    const hardline = evaluateHardline(request.command);
    if (hardline.decision === 'deny') return hardline;
    return matchUserDenyRule(request.command, this.userDenyRules);
  }

  private async finalizeInvalid(
    input: unknown,
    decision: PermissionDecision
  ): Promise<PermissionDecision> {
    const request = invalidAuditRequest(input, this.profile);
    return this.finalize(request, decision, {
      risk: {
        risk: 'safe',
        ruleId: 'risk.invalid-request',
        reason: 'Request could not be normalized.',
        recoverable: true,
      },
    });
  }

  private async finalize(
    request: PermissionRequest,
    decision: PermissionDecision,
    facts: EvaluationFacts
  ): Promise<PermissionDecision> {
    const key = pendingKey(request);
    if (decision.decision === 'prompt') {
      this.pendingPrompts.set(key, pendingFingerprint(request, this.profile.version));
    } else {
      this.pendingPrompts.delete(key);
    }
    await recordDecision(
      this.auditStore,
      {
        request,
        decision,
        ...(facts.grant ? { grantId: facts.grant.id } : {}),
        ...(facts.reviewerOutcome ? { reviewerOutcome: facts.reviewerOutcome } : {}),
      },
      this.onOperationalError
    );
    return {
      ...decision,
      normalizedRuleKey: facts.risk.ruleId,
      policyFingerprint: permissionPolicyFingerprint(this.profile),
    };
  }
}
