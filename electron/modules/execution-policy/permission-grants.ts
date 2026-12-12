import * as path from 'path';
import type { PermissionRequest } from './types';

export type PermissionGrantScope = 'once' | 'session' | 'always' | 'unattended';

export interface PermissionGrant {
  id: string;
  scope: PermissionGrantScope;
  sessionId?: string;
  /** Root task/run identity. Required for task-scoped session grants. */
  runId?: string;
  /** A once grant may only satisfy the exact approval request/tool call. */
  requestId?: string;
  toolCallId?: string;
  projectId?: string;
  workspaceRoot?: string;
  surfaces: string[];
  ruleKey: string;
  targetKeys: string[];
  networkOrigins: string[];
  createdBy: string;
  grantedAt: string;
  expiresAt?: string;
  revokedAt?: string;
  policyVersion: string;
  policyFingerprint: string;
}

export interface PermissionGrantStore {
  createGrant(grant: PermissionGrant): Promise<PermissionGrant>;
  listGrants(): Promise<PermissionGrant[]>;
  revokeGrant(id: string, revokedAt?: string): Promise<PermissionGrant | null>;
  match(request: PermissionRequest): Promise<PermissionGrant | null>;
}

type GrantRequest = PermissionRequest & {
  projectId?: string;
  ruleKey?: string;
  policyVersion?: string;
  policyFingerprint?: string;
  networkOrigins?: string[];
};

const scopeRank: Record<PermissionGrantScope, number> = {
  once: 0,
  session: 1,
  unattended: 2,
  always: 3,
};

/** The sole target identity consumed by grants: Task 1's typed normal form. */
export function targetKeysFor(request: PermissionRequest): string[] | null {
  const keys = request.targets.map((target) =>
    target.normalizedValue ? `${target.kind}:${target.normalizedValue}` : null
  );
  return keys.every((key): key is string => Boolean(key)) ? unique(keys) : null;
}

export function canonicalWorkspaceRoot(root: string | undefined): string | null {
  if (!root || !path.isAbsolute(root)) return null;
  return path.normalize(root);
}

export function isActiveGrant(grant: PermissionGrant, now = new Date()): boolean {
  return (
    !grant.revokedAt && (!grant.expiresAt || new Date(grant.expiresAt).getTime() > now.getTime())
  );
}

export function unattendedGrantFailure(
  grant: PermissionGrant,
  request: PermissionRequest,
  now = new Date()
): string | null {
  const extended = request as unknown as GrantRequest;
  if (
    !nonempty(grant.projectId) ||
    !nonempty(extended.projectId) ||
    grant.projectId !== extended.projectId
  )
    return 'grant.project';
  if (
    !canonicalWorkspaceRoot(grant.workspaceRoot) ||
    !canonicalWorkspaceRoot(request.workspaceRoot) ||
    canonicalWorkspaceRoot(grant.workspaceRoot) !== canonicalWorkspaceRoot(request.workspaceRoot)
  )
    return 'grant.workspace';
  if (!validFuture(grant.expiresAt, now)) return 'grant.expired';
  if (
    !nonempty(grant.policyVersion) ||
    !nonempty(extended.policyVersion) ||
    grant.policyVersion !== extended.policyVersion
  )
    return 'grant.policy-version';
  if (
    !nonempty(grant.policyFingerprint) ||
    !nonempty(extended.policyFingerprint) ||
    grant.policyFingerprint !== extended.policyFingerprint
  )
    return 'grant.policy-fingerprint';
  const requestedTargets = targetKeysFor(request);
  if (!requestedTargets || !grant.targetKeys.length || !sameSet(grant.targetKeys, requestedTargets))
    return 'grant.target';
  const origins = extended.networkOrigins;
  if (
    !Array.isArray(origins) ||
    !grant.networkOrigins.every(isCanonicalOrigin) ||
    !sameSet(grant.networkOrigins, origins)
  )
    return 'grant.network-origin';
  if (
    (request.surface === 'network' || request.surface === 'browser') &&
    (!origins.length || !grant.networkOrigins.length)
  )
    return 'grant.network-origin';
  return null;
}

export function isValidGrant(grant: PermissionGrant, now = new Date()): boolean {
  if (
    !nonempty(grant.id) ||
    !nonempty(grant.ruleKey) ||
    !grant.surfaces.length ||
    !grant.targetKeys.length ||
    !grant.targetKeys.every(isCanonicalTargetKey)
  )
    return false;
  if (grant.scope === 'once' && (!nonempty(grant.requestId) || !nonempty(grant.toolCallId)))
    return false;
  if (grant.scope === 'session' && (!nonempty(grant.sessionId) || !nonempty(grant.runId))) {
    return false;
  }
  if (grant.scope !== 'unattended') return true;
  if (!grant.networkOrigins.every(isCanonicalOrigin)) return false;
  if (
    grant.surfaces.some((surface) => surface === 'network' || surface === 'browser') &&
    !grant.networkOrigins.length
  )
    return false;
  const probe = {
    requestId: grant.requestId ?? 'durable-grant-validation',
    sessionId: grant.sessionId ?? 'durable-grant-validation',
    runId: 'durable-grant-validation',
    toolCallId: grant.toolCallId ?? 'durable-grant-validation',
    surface: grant.surfaces[0] as PermissionRequest['surface'],
    action: 'validate',
    targets: grant.targetKeys.map((key) => {
      const [kind, ...rest] = key.split(':');
      return { kind, value: rest.join(':'), normalizedValue: rest.join(':') };
    }),
    source: 'automation' as const,
    environment: 'local' as const,
    runMode: 'standard' as const,
    workspaceRoot: grant.workspaceRoot,
    projectId: grant.projectId,
    ruleKey: grant.ruleKey,
    policyVersion: grant.policyVersion,
    policyFingerprint: grant.policyFingerprint,
    networkOrigins: grant.networkOrigins,
  } as unknown as PermissionRequest;
  return unattendedGrantFailure(grant, probe, now) === null;
}

export function grantMatchesRequest(grant: PermissionGrant, request: PermissionRequest): boolean {
  const extended = request as unknown as GrantRequest;
  if (!isValidGrant(grant) || !isActiveGrant(grant) || grant.ruleKey !== extended.ruleKey)
    return false;
  if (!grant.surfaces.includes(request.surface)) return false;
  if (
    grant.scope === 'session' &&
    (grant.sessionId !== request.sessionId || grant.runId !== request.runId)
  )
    return false;
  if (
    grant.scope === 'once' &&
    (grant.requestId !== request.requestId || grant.toolCallId !== request.toolCallId)
  )
    return false;
  const requestedTargets = targetKeysFor(request);
  if (!requestedTargets) return false;
  if (grant.scope === 'unattended') return unattendedGrantFailure(grant, request) === null;
  return sameSet(grant.targetKeys, requestedTargets);
}

export function sortGrants(grants: readonly PermissionGrant[]): PermissionGrant[] {
  return [...grants].sort(
    (left, right) =>
      scopeRank[left.scope] - scopeRank[right.scope] ||
      right.targetKeys.length - left.targetKeys.length ||
      right.grantedAt.localeCompare(left.grantedAt) ||
      left.id.localeCompare(right.id)
  );
}

export async function matchGrant(store: PermissionGrantStore, request: PermissionRequest) {
  return store.match(request);
}

export class InMemoryPermissionGrantStore implements PermissionGrantStore {
  private readonly grants = new Map<string, PermissionGrant>();

  async createGrant(grant: PermissionGrant): Promise<PermissionGrant> {
    if (!isValidGrant(grant)) throw new Error('Invalid permission grant.');
    if (this.grants.has(grant.id)) throw new Error(`Permission grant ${grant.id} already exists.`);
    const copy = cloneGrant(grant);
    this.grants.set(copy.id, copy);
    return cloneGrant(copy);
  }

  async listGrants(): Promise<PermissionGrant[]> {
    return sortGrants(Array.from(this.grants.values())).map(cloneGrant);
  }

  async revokeGrant(
    id: string,
    revokedAt = new Date().toISOString()
  ): Promise<PermissionGrant | null> {
    const grant = this.grants.get(id);
    if (!grant) return null;
    const revoked = { ...grant, revokedAt };
    this.grants.set(id, revoked);
    return cloneGrant(revoked);
  }

  async match(request: PermissionRequest): Promise<PermissionGrant | null> {
    for (const grant of sortGrants(Array.from(this.grants.values()))) {
      if (!grantMatchesRequest(grant, request)) continue;
      if (grant.scope === 'once') this.grants.delete(grant.id);
      return cloneGrant(grant);
    }
    return null;
  }
}

export function cloneGrant(grant: PermissionGrant): PermissionGrant {
  return {
    ...grant,
    surfaces: [...grant.surfaces],
    targetKeys: [...grant.targetKeys],
    networkOrigins: [...grant.networkOrigins],
  };
}

function nonempty(value: string | undefined): value is string {
  return Boolean(value?.trim());
}
function validFuture(value: string | undefined, now: Date): boolean {
  return Boolean(
    value && Number.isFinite(new Date(value).getTime()) && new Date(value).getTime() > now.getTime()
  );
}
function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
function sameSet(left: readonly string[], right: readonly string[]): boolean {
  const a = unique(left);
  const b = unique(right);
  return a.length === b.length && a.every((value) => b.includes(value));
}
function isCanonicalOrigin(value: string): boolean {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}
function isCanonicalTargetKey(value: string): boolean {
  const separator = value.indexOf(':');
  return separator > 0 && separator < value.length - 1;
}
