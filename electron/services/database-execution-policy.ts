import type {
  PermissionAuditStore,
  PermissionDecisionAudit,
} from '../modules/execution-policy/audit-recorder';
import type {
  PermissionGrant,
  PermissionGrantStore,
} from '../modules/execution-policy/permission-grants';
import {
  cloneGrant,
  grantMatchesRequest,
  isValidGrant,
  sortGrants,
} from '../modules/execution-policy/permission-grants';
import type { PermissionRequest } from '../modules/execution-policy/types';
import type { DatabaseHelperContext } from './database-helpers';
import type { PermissionDecisionAuditDB, PermissionGrantDB } from './database-types';

export function grantToRow(grant: PermissionGrant): PermissionGrantDB {
  return {
    id: grant.id,
    scope: grant.scope,
    session_id: grant.sessionId,
    run_id: grant.runId,
    request_id: grant.requestId,
    tool_call_id: grant.toolCallId,
    project_id: grant.projectId,
    workspace_root: grant.workspaceRoot,
    surfaces_json: JSON.stringify(grant.surfaces),
    rule_key: grant.ruleKey,
    targets_json: JSON.stringify(grant.targetKeys),
    network_origins_json: JSON.stringify(grant.networkOrigins),
    created_by: grant.createdBy,
    granted_at: grant.grantedAt,
    expires_at: grant.expiresAt,
    revoked_at: grant.revokedAt,
    policy_version: grant.policyVersion,
    policy_fingerprint: grant.policyFingerprint,
  };
}

export function rowToGrant(row: PermissionGrantDB): PermissionGrant {
  return {
    id: row.id,
    scope: row.scope,
    sessionId: row.session_id,
    runId: row.run_id,
    requestId: row.request_id,
    toolCallId: row.tool_call_id,
    projectId: row.project_id,
    workspaceRoot: row.workspace_root,
    surfaces: parseStringArray(row.surfaces_json),
    ruleKey: row.rule_key,
    targetKeys: parseStringArray(row.targets_json),
    networkOrigins: parseStringArray(row.network_origins_json),
    createdBy: row.created_by,
    grantedAt: row.granted_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    policyVersion: row.policy_version,
    policyFingerprint: row.policy_fingerprint,
  };
}

export function auditToRow(audit: PermissionDecisionAudit): PermissionDecisionAuditDB {
  return {
    id: audit.id,
    request_id: audit.requestId,
    session_id: audit.sessionId,
    run_id: audit.runId,
    tool_call_id: audit.toolCallId,
    surface: audit.surface,
    action: audit.action,
    target_summary_json: audit.targetSummaryJson,
    run_mode: audit.runMode,
    source: audit.source,
    rule_id: audit.ruleId,
    risk: audit.risk,
    decision: audit.decision,
    decision_source: audit.decisionSource,
    grant_id: audit.grantId,
    reviewer_outcome_json: audit.reviewerOutcomeJson,
    created_at: audit.createdAt,
  };
}

export function rowToAudit(row: PermissionDecisionAuditDB): PermissionDecisionAudit {
  return {
    id: row.id,
    requestId: row.request_id,
    sessionId: row.session_id,
    runId: row.run_id,
    toolCallId: row.tool_call_id,
    surface: row.surface,
    action: row.action,
    targetSummaryJson: row.target_summary_json,
    runMode: row.run_mode,
    source: row.source,
    ruleId: row.rule_id,
    risk: row.risk,
    decision: row.decision,
    decisionSource: row.decision_source,
    grantId: row.grant_id,
    reviewerOutcomeJson: row.reviewer_outcome_json,
    createdAt: row.created_at,
  };
}

function parseStringArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')
      ? [...parsed]
      : [];
    // Malformed persisted JSON array is treated as empty.
  } catch {
    return [];
  }
}

export async function createPermissionGrant(
  ctx: DatabaseHelperContext,
  grant: PermissionGrant
): Promise<PermissionGrant> {
  await ctx.ensureReady();
  if (!isValidGrant(grant)) throw new Error('Invalid permission grant.');
  const row = grantToRow(grant);
  if (ctx.backend === 'file') {
    if (ctx.fileBackend.permissionGrants.has(row.id)) {
      throw new Error(`Permission grant ${row.id} already exists.`);
    }
    persistFileMutation(ctx, ctx.fileBackend.permissionGrants, row.id, { ...row });
    return cloneGrant(grant);
  }
  ctx
    .sqlite()
    .prepare(
      `INSERT INTO permission_grants (
        id, scope, session_id, run_id, request_id, tool_call_id, project_id, workspace_root, surfaces_json, rule_key, targets_json,
        network_origins_json, created_by, granted_at, expires_at, revoked_at, policy_version, policy_fingerprint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.id,
      row.scope,
      row.session_id ?? null,
      row.run_id ?? null,
      row.request_id ?? null,
      row.tool_call_id ?? null,
      row.project_id ?? null,
      row.workspace_root ?? null,
      row.surfaces_json,
      row.rule_key,
      row.targets_json,
      row.network_origins_json,
      row.created_by,
      row.granted_at,
      row.expires_at ?? null,
      row.revoked_at ?? null,
      row.policy_version,
      row.policy_fingerprint
    );
  return cloneGrant(grant);
}

export async function listPermissionGrants(ctx: DatabaseHelperContext): Promise<PermissionGrant[]> {
  await ctx.ensureReady();
  const rows =
    ctx.backend === 'file'
      ? Array.from(ctx.fileBackend.permissionGrants.values(), (row) => ({ ...row }))
      : (ctx
          .sqlite()
          .prepare('SELECT * FROM permission_grants ORDER BY granted_at DESC')
          .all() as PermissionGrantDB[]);
  return sortGrants(rows.map(rowToGrant).filter((grant) => isValidGrant(grant))).map(cloneGrant);
}

export async function revokePermissionGrant(
  ctx: DatabaseHelperContext,
  id: string,
  revokedAt = new Date().toISOString()
): Promise<PermissionGrant | null> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    const row = ctx.fileBackend.permissionGrants.get(id);
    if (!row) return null;
    const next = { ...row, revoked_at: revokedAt };
    persistFileMutation(ctx, ctx.fileBackend.permissionGrants, id, next);
    return rowToGrant(next);
  }
  const existing = ctx.sqlite().prepare('SELECT * FROM permission_grants WHERE id = ?').get(id) as
    PermissionGrantDB | undefined;
  if (!existing) return null;
  ctx
    .sqlite()
    .prepare('UPDATE permission_grants SET revoked_at = ? WHERE id = ?')
    .run(revokedAt, id);
  return rowToGrant({ ...existing, revoked_at: revokedAt });
}

export async function matchPermissionGrant(
  ctx: DatabaseHelperContext,
  request: PermissionRequest
): Promise<PermissionGrant | null> {
  const grants = await listPermissionGrants(ctx);
  const grant = grants.find((candidate) => grantMatchesRequest(candidate, request));
  if (!grant) return null;
  if (grant.scope === 'once') {
    // Delete by id only after identifying a still-active candidate. The
    // successful delete is the atomic consumption acknowledgement.
    if (!(await consumeOnceGrant(ctx, grant.id))) return null;
  }
  return cloneGrant(grant);
}

async function consumeOnceGrant(ctx: DatabaseHelperContext, id: string): Promise<boolean> {
  await ctx.ensureReady();
  if (ctx.backend === 'file') {
    if (!ctx.fileBackend.permissionGrants.has(id)) return false;
    persistFileMutation(ctx, ctx.fileBackend.permissionGrants, id, undefined);
    return true;
  }
  const result = ctx
    .sqlite()
    .prepare("DELETE FROM permission_grants WHERE id = ? AND scope = 'once' AND revoked_at IS NULL")
    .run(id) as { changes?: number };
  return (result.changes ?? 0) === 1;
}

export async function recordPermissionDecisionAudit(
  ctx: DatabaseHelperContext,
  audit: PermissionDecisionAudit
): Promise<PermissionDecisionAudit> {
  await ctx.ensureReady();
  const row = auditToRow(audit);
  if (ctx.backend === 'file') {
    if (ctx.fileBackend.permissionDecisionAudit.has(row.id)) {
      throw new Error(`Permission decision audit ${row.id} already exists.`);
    }
    persistFileMutation(ctx, ctx.fileBackend.permissionDecisionAudit, row.id, { ...row });
    return { ...audit };
  }
  ctx
    .sqlite()
    .prepare(
      `INSERT INTO permission_decision_audit (
        id, request_id, session_id, run_id, tool_call_id, surface, action, target_summary_json,
        run_mode, source, rule_id, risk, decision, decision_source, grant_id, reviewer_outcome_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.id,
      row.request_id,
      row.session_id,
      row.run_id,
      row.tool_call_id,
      row.surface,
      row.action,
      row.target_summary_json,
      row.run_mode,
      row.source,
      row.rule_id,
      row.risk,
      row.decision,
      row.decision_source,
      row.grant_id ?? null,
      row.reviewer_outcome_json ?? null,
      row.created_at
    );
  return { ...audit };
}

/** Mutate the JSON fallback only if the atomic file replacement succeeds. */
function persistFileMutation<T>(
  ctx: DatabaseHelperContext,
  entries: Map<string, T>,
  id: string,
  next: T | undefined
): void {
  const hadPrevious = entries.has(id);
  const previous = entries.get(id);
  if (next === undefined) entries.delete(id);
  else entries.set(id, next);
  try {
    ctx.persistFileBackend();
  } catch (error) {
    if (hadPrevious) entries.set(id, previous as T);
    else entries.delete(id);
    throw error;
  }
}

export function createPermissionGrantRepository(options: { fileRows: PermissionGrantDB[] }): {
  create(row: PermissionGrantDB): Promise<PermissionGrantDB>;
  list(): Promise<PermissionGrantDB[]>;
} {
  return {
    async create(row) {
      if (options.fileRows.some((existing) => existing.id === row.id)) {
        throw new Error(`Permission grant ${row.id} already exists.`);
      }
      options.fileRows.push({ ...row });
      return { ...row };
    },
    async list() {
      return options.fileRows.map((row) => ({ ...row }));
    },
  };
}

export function createPermissionDecisionAuditRepository(options: {
  fileRows: PermissionDecisionAuditDB[];
}): PermissionAuditStore {
  return {
    async recordDecision(audit) {
      const row = auditToRow(audit);
      if (options.fileRows.some((existing) => existing.id === row.id)) {
        throw new Error(`Permission decision audit ${row.id} already exists.`);
      }
      options.fileRows.push({ ...row });
      return rowToAudit({ ...row });
    },
  };
}

/** Adapter used by the policy engine to persist grants through DatabaseService. */
export function createDatabasePermissionGrantStore(
  ctx: DatabaseHelperContext
): PermissionGrantStore {
  return {
    createGrant: (grant) => createPermissionGrant(ctx, grant),
    listGrants: () => listPermissionGrants(ctx),
    revokeGrant: (id, revokedAt) => revokePermissionGrant(ctx, id, revokedAt),
    match: (request) => matchPermissionGrant(ctx, request),
  };
}

/** Adapter used by the policy engine to persist decision audits through DatabaseService. */
export function createDatabasePermissionAuditStore(
  ctx: DatabaseHelperContext
): PermissionAuditStore {
  return {
    recordDecision: (audit) => recordPermissionDecisionAudit(ctx, audit),
  };
}
