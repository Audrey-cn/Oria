import { isAbsolute, normalize as normalizePath } from 'path';
import { emitCapabilityStateInvalidation } from '../../shared/app-protocol-signals';
import { getDefaultSessionWorkspaceAuthority } from '../workspace-authority/default';
import { toolRegistryService } from '../tool-registry';
import { RESTRICTED_NODE_STDIN_COMMAND, issueTrustedCommandStdin } from '../command-executor';
import type { PermissionGrant } from '../execution-policy';
import {
  findById,
  nowIso,
  readRegistry,
  sortByUpdate,
  withRegistryMutation,
  writeRegistry,
} from './registry';
import {
  UNATTENDED_PREVIEW_TTL_MS,
  automationGrantView,
  automationIdForGrant,
  buildAuthorizationPreview,
  buildUnattendedAgentGrant,
  buildUnattendedShellGrant,
  buildUnattendedShellGrantBinding,
  capabilityForGrant,
  classifyAutomationGrant,
  exactLegacyGrant,
  legacyGrantShapeReason,
  requiredUnattendedCapability,
  sameStringSet,
  validateUnattendedExpiry,
  type FileBackedEntryBinding,
} from './unattended-binding';
import type { AutomationExecutionResult, TrustedAutomationExecutionContext } from './execution';
import type {
  AutomationItem,
  AutomationUnattendedAuthorizationPreview,
  AutomationUnattendedGrant,
  CreateAutomationUnattendedPreviewInput,
  GrantAutomationUnattendedRequest,
} from './types';

interface StoredUnattendedAuthorizationPreview {
  value: AutomationUnattendedAuthorizationPreview;
  createdAtMs: number;
  consumed: boolean;
}

const unattendedAuthorizationPreviews = new Map<string, StoredUnattendedAuthorizationPreview>();
let unattendedAuthorizationTail: Promise<void> = Promise.resolve();

async function withUnattendedAuthorizationAuthority<T>(operation: () => Promise<T>): Promise<T> {
  const previous = unattendedAuthorizationTail;
  let release!: () => void;
  unattendedAuthorizationTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
}

let legacyMigrationTail: Promise<void> = Promise.resolve();

export async function migrateLegacyUnattendedGrants(): Promise<void> {
  const previous = legacyMigrationTail;
  let release!: () => void;
  legacyMigrationTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    const snapshot = await withRegistryMutation(() => readRegistry());
    const legacy = snapshot.unattendedGrants ?? [];
    if (legacy.length === 0) return;
    const existing = await toolRegistryService.listPermissionGrants({ includeInactive: true });
    const processed = new Set<string>();
    const reasons = new Map<string, string>();
    for (const record of legacy) {
      const automation = findById(snapshot, record.automationId);
      if (!automation) {
        processed.add(record.id);
        reasons.set(record.automationId, 'legacy-definition-missing');
        continue;
      }
      const shapeReason = legacyGrantShapeReason(record);
      if (shapeReason) {
        processed.add(record.id);
        reasons.set(record.automationId, shapeReason);
        continue;
      }
      let workspaceRelease: (() => void) | undefined;
      let candidate: PermissionGrant | undefined;
      try {
        const lease = await getDefaultSessionWorkspaceAuthority().acquireStartupLease(
          record.sessionId
        );
        workspaceRelease = lease.release;
        const workspace = lease.workspace;
        if (
          workspace.workspaceKind !== 'project' ||
          workspace.projectId !== record.projectId ||
          !workspace.workspaceRoot ||
          normalizePath(workspace.workspaceRoot) !== normalizePath(record.workspaceRoot)
        ) {
          processed.add(record.id);
          reasons.set(record.automationId, 'legacy-workspace-mismatch');
          continue;
        }
        candidate = exactLegacyGrant(record, automation);
      } catch {
        processed.add(record.id);
        reasons.set(record.automationId, 'legacy-workspace-unavailable');
        continue;
      } finally {
        workspaceRelease?.();
      }
      if (!candidate) {
        processed.add(record.id);
        reasons.set(
          record.automationId,
          record.capability === 'agent-prompt'
            ? 'legacy-agent-effects-unknown'
            : 'legacy-scope-not-verifiable'
        );
        continue;
      }
      const duplicate = existing.find((grant) => grant.id === candidate.id);
      if (duplicate) {
        if (
          duplicate.scope === candidate.scope &&
          duplicate.ruleKey === candidate.ruleKey &&
          sameStringSet(duplicate.surfaces, candidate.surfaces) &&
          sameStringSet(duplicate.targetKeys, candidate.targetKeys) &&
          sameStringSet(duplicate.networkOrigins, candidate.networkOrigins)
        ) {
          processed.add(record.id);
        }
        continue;
      }
      try {
        await toolRegistryService.createPermissionGrant(candidate);
        processed.add(record.id);
      } catch {
        reasons.set(record.automationId, 'legacy-migration-persistence-failed');
      }
    }
    await withRegistryMutation(() => {
      const current = readRegistry();
      const remaining = (current.unattendedGrants ?? []).filter(
        (record) => !processed.has(record.id)
      );
      const automations = current.automations.map((automation) => {
        const reason = reasons.get(automation.id);
        return reason ? { ...automation, lastAuthorizationReason: reason } : automation;
      });
      writeRegistry(sortByUpdate({ ...current, automations, unattendedGrants: remaining }));
    });
  } finally {
    release();
  }
}

export async function matchingShellGrant(
  automation: AutomationItem,
  options: { includeInactive?: boolean } = {}
): Promise<{ grant?: PermissionGrant; entry?: FileBackedEntryBinding; reason: string }> {
  const all = await toolRegistryService.listPermissionGrants({
    includeInactive: options.includeInactive ?? true,
  });
  const candidates = all.filter(
    (grant) =>
      grant.scope === 'unattended' &&
      automationIdForGrant(grant) === automation.id &&
      capabilityForGrant(grant) === 'shell'
  );
  for (const grant of candidates) {
    if (grant.revokedAt) continue;
    if (!grant.expiresAt || Date.parse(grant.expiresAt) <= Date.now()) continue;
    if (!grant.sessionId || !grant.projectId || !grant.workspaceRoot) continue;
    let expected: PermissionGrant;
    let entry: FileBackedEntryBinding | undefined;
    try {
      const binding = buildUnattendedShellGrantBinding({
        automation,
        sessionId: grant.sessionId,
        projectId: grant.projectId,
        workspaceRoot: grant.workspaceRoot,
        expiresAt: grant.expiresAt,
      });
      expected = binding.grant;
      entry = binding.entry;
      // Invalid legacy automation binding is skipped during recovery.
    } catch {
      continue;
    }
    if (
      grant.ruleKey === expected.ruleKey &&
      grant.policyVersion === expected.policyVersion &&
      grant.policyFingerprint === expected.policyFingerprint &&
      sameStringSet(grant.surfaces, expected.surfaces) &&
      sameStringSet(grant.targetKeys, expected.targetKeys) &&
      sameStringSet(grant.networkOrigins, expected.networkOrigins)
    ) {
      return { grant, ...(entry ? { entry } : {}), reason: 'grant.exact-match' };
    }
  }
  if (candidates.some((grant) => Boolean(grant.revokedAt))) {
    return { reason: 'grant.revoked' };
  }
  if (candidates.some((grant) => !grant.expiresAt || Date.parse(grant.expiresAt) <= Date.now())) {
    return { reason: 'grant.expired' };
  }
  return { reason: candidates.length > 0 ? 'grant.scope-mismatch' : 'grant.missing' };
}

export async function matchingAgentGrant(
  automation: AutomationItem
): Promise<{ grant?: PermissionGrant; reason: string }> {
  const all = await toolRegistryService.listPermissionGrants({ includeInactive: true });
  const candidates = all.filter(
    (grant) =>
      grant.scope === 'unattended' &&
      automationIdForGrant(grant) === automation.id &&
      capabilityForGrant(grant) === 'agent-prompt'
  );
  for (const grant of candidates) {
    if (grant.revokedAt || !grant.expiresAt || Date.parse(grant.expiresAt) <= Date.now()) continue;
    if (!grant.sessionId || !grant.projectId || !grant.workspaceRoot) continue;
    const expected = buildUnattendedAgentGrant({
      automation,
      sessionId: grant.sessionId,
      projectId: grant.projectId,
      workspaceRoot: grant.workspaceRoot,
      expiresAt: grant.expiresAt,
    });
    if (
      grant.ruleKey === expected.ruleKey &&
      grant.policyVersion === expected.policyVersion &&
      grant.policyFingerprint === expected.policyFingerprint &&
      sameStringSet(grant.surfaces, expected.surfaces) &&
      sameStringSet(grant.targetKeys, expected.targetKeys) &&
      sameStringSet(grant.networkOrigins, expected.networkOrigins)
    ) {
      return { grant, reason: 'grant.exact-match' };
    }
  }
  if (candidates.some((grant) => Boolean(grant.revokedAt))) return { reason: 'grant.revoked' };
  if (candidates.some((grant) => !grant.expiresAt || Date.parse(grant.expiresAt) <= Date.now())) {
    return { reason: 'grant.expired' };
  }
  return { reason: candidates.length > 0 ? 'grant.scope-mismatch' : 'grant.missing' };
}

export async function resolveUnattendedExecutionContext(automation: AutomationItem): Promise<
  | {
      ok: true;
      context: TrustedAutomationExecutionContext;
      release: () => void;
      command?: string;
    }
  | { ok: false; result: AutomationExecutionResult }
> {
  const shellMatch = automation.agentPrompt ? undefined : await matchingShellGrant(automation);
  const match = automation.agentPrompt ? await matchingAgentGrant(automation) : shellMatch!;
  const active = match.grant ? [match.grant] : [];
  if (active.length === 0) {
    return {
      ok: false,
      result: {
        status: 'error',
        output: '',
        error: 'Scheduled execution needs an exact active unattended authorization.',
        errorCode: 'automation_needs_authorization',
        authorizationReason: automation.lastAuthorizationReason?.startsWith('legacy-')
          ? automation.lastAuthorizationReason
          : match.reason,
      },
    };
  }

  const authority = getDefaultSessionWorkspaceAuthority();
  for (const grant of active) {
    let release: (() => void) | undefined;
    try {
      if (!grant.sessionId) continue;
      const lease = await authority.acquireStartupLease(grant.sessionId);
      release = lease.release;
      const workspace = lease.workspace;
      if (
        workspace.workspaceKind === 'project' &&
        typeof workspace.projectId === 'string' &&
        typeof workspace.workspaceRoot === 'string' &&
        workspace.projectId === grant.projectId &&
        workspace.workspaceRoot === grant.workspaceRoot
      ) {
        const entry = shellMatch?.entry;
        if (!automation.agentPrompt && !entry) continue;
        return {
          ok: true,
          context: {
            sessionId: grant.sessionId,
            workspaceRoot: workspace.workspaceRoot,
            projectId: workspace.projectId,
            automationId: automation.id,
            ...(entry
              ? {
                  permissionTargets: entry.targets,
                  trustedCommandStdin: issueTrustedCommandStdin(
                    RESTRICTED_NODE_STDIN_COMMAND,
                    entry.bytes
                  ),
                }
              : {}),
          },
          ...(entry ? { command: RESTRICTED_NODE_STDIN_COMMAND } : {}),
          release: () => {
            release?.();
          },
        };
      }
    } catch {
      // A grant never overrides the current durable session/workspace authority.
    }
    release?.();
  }

  return {
    ok: false,
    result: {
      status: 'error',
      output: '',
      error: 'The granted automation workspace no longer matches its persisted project.',
      errorCode: 'automation_unattended_workspace_mismatch',
      authorizationReason: 'grant.workspace-authority-mismatch',
    },
  };
}

export const unattendedAuthorizationService = {
  listUnattendedGrants: async (scope: {
    projectId: string;
    workspaceRoot: string;
    automationId?: string;
  }): Promise<AutomationUnattendedGrant[]> => {
    await migrateLegacyUnattendedGrants();
    const registry = await withRegistryMutation(() => readRegistry());
    const grants = await toolRegistryService.listPermissionGrants({ includeInactive: true });
    return grants.flatMap((grant) => {
      if (
        grant.scope !== 'unattended' ||
        grant.projectId !== scope.projectId ||
        grant.workspaceRoot !== scope.workspaceRoot
      ) {
        return [];
      }
      const automationId = automationIdForGrant(grant);
      const capability = capabilityForGrant(grant);
      if (
        !automationId ||
        !capability ||
        (scope.automationId && scope.automationId !== automationId)
      ) {
        return [];
      }
      const automation = findById(registry, automationId);
      const classification = classifyAutomationGrant(grant, automation, capability);
      return [
        automationGrantView(grant, automationId, grant.sessionId ?? '', capability, classification),
      ];
    });
  },

  previewUnattended: async (
    request: CreateAutomationUnattendedPreviewInput
  ): Promise<AutomationUnattendedAuthorizationPreview> =>
    withUnattendedAuthorizationAuthority(async () => {
      const nowMs = Date.now();
      validateUnattendedExpiry(request.expiresAt, nowMs);
      const authority = getDefaultSessionWorkspaceAuthority();
      const lease = await authority.acquireStartupLease(request.sessionId);
      try {
        const workspace = lease.workspace;
        if (
          workspace.workspaceKind !== 'project' ||
          !workspace.projectId ||
          !workspace.workspaceRoot ||
          !isAbsolute(workspace.workspaceRoot)
        ) {
          throw new Error('Unattended grants require a persisted project session.');
        }
        const registry = await withRegistryMutation(() => readRegistry());
        const automation = findById(registry, request.automationId);
        if (!automation) throw new Error(`Automation ${request.automationId} not found.`);
        const requiredCapability = requiredUnattendedCapability(automation);
        if (request.capability !== requiredCapability) {
          throw new Error(`Automation requires ${requiredCapability} capability.`);
        }
        const preview = buildAuthorizationPreview({
          automation,
          sessionId: request.sessionId,
          projectId: workspace.projectId,
          workspaceRoot: workspace.workspaceRoot,
          capability: request.capability,
          expiresAt: request.expiresAt,
          nowMs,
        });
        for (const [id, stored] of unattendedAuthorizationPreviews) {
          if (stored.createdAtMs + UNATTENDED_PREVIEW_TTL_MS <= nowMs) {
            unattendedAuthorizationPreviews.delete(id);
          }
        }
        unattendedAuthorizationPreviews.set(preview.previewId, {
          value: preview,
          createdAtMs: nowMs,
          consumed: false,
        });
        return preview;
      } finally {
        lease.release();
      }
    }),

  getUnattendedPreviewSessionId: (previewId: string): string | undefined => {
    const stored = unattendedAuthorizationPreviews.get(previewId);
    if (
      !stored ||
      stored.consumed ||
      stored.createdAtMs + UNATTENDED_PREVIEW_TTL_MS <= Date.now()
    ) {
      return undefined;
    }
    return stored.value.sessionId;
  },

  grantUnattended: async (
    request: GrantAutomationUnattendedRequest
  ): Promise<AutomationUnattendedGrant> => {
    return withUnattendedAuthorizationAuthority(async () => {
      const stored = unattendedAuthorizationPreviews.get(request.previewId);
      if (!stored) throw new Error('authorization_preview_stale');
      if (stored.consumed) throw new Error('authorization_preview_consumed');
      if (stored.createdAtMs + UNATTENDED_PREVIEW_TTL_MS <= Date.now()) {
        unattendedAuthorizationPreviews.delete(request.previewId);
        throw new Error('authorization_preview_expired');
      }
      stored.consumed = true;
      const preview = stored.value;
      if (request.expiresAt !== preview.expiresAt) throw new Error('authorization_preview_stale');
      validateUnattendedExpiry(request.expiresAt);
      const lease = await getDefaultSessionWorkspaceAuthority().acquireStartupLease(
        preview.sessionId
      );
      try {
        const workspace = lease.workspace;
        const registry = await withRegistryMutation(() => readRegistry());
        const automation = findById(registry, preview.automationId);
        if (
          !automation ||
          workspace.workspaceKind !== 'project' ||
          workspace.projectId !== preview.projectId ||
          !workspace.workspaceRoot ||
          normalizePath(workspace.workspaceRoot) !== normalizePath(preview.workspaceRoot) ||
          requiredUnattendedCapability(automation) !== preview.capability
        ) {
          throw new Error('authorization_preview_stale');
        }
        const current = buildAuthorizationPreview({
          automation,
          sessionId: preview.sessionId,
          projectId: workspace.projectId,
          workspaceRoot: workspace.workspaceRoot,
          capability: preview.capability,
          expiresAt: request.expiresAt,
          nowMs: Date.now(),
        });
        if (
          current.definitionFingerprint !== preview.definitionFingerprint ||
          current.previewFingerprint !== preview.previewFingerprint
        ) {
          throw new Error('authorization_preview_stale');
        }
        const grantInput = {
          automation,
          sessionId: preview.sessionId,
          projectId: workspace.projectId,
          workspaceRoot: workspace.workspaceRoot,
          expiresAt: request.expiresAt,
        };
        const permissionGrant =
          preview.capability === 'agent-prompt'
            ? buildUnattendedAgentGrant(grantInput)
            : buildUnattendedShellGrant(grantInput);
        const persisted = await toolRegistryService.createPermissionGrant(permissionGrant);
        const grant = automationGrantView(
          persisted,
          preview.automationId,
          preview.sessionId,
          preview.capability,
          { active: true }
        );
        emitCapabilityStateInvalidation('automations');
        return grant;
      } finally {
        lease.release();
      }
    });
  },

  revokeUnattended: async (
    id: string,
    scope: { projectId: string; workspaceRoot: string }
  ): Promise<AutomationUnattendedGrant> => {
    const grants = await toolRegistryService.listPermissionGrants({ includeInactive: true });
    const current = grants.find((grant) => grant.id === id && grant.scope === 'unattended');
    if (!current) throw new Error(`Unattended automation grant ${id} not found.`);
    if (current.projectId !== scope.projectId || current.workspaceRoot !== scope.workspaceRoot) {
      throw new Error('Unattended automation grant does not belong to this project workspace.');
    }
    const automationId = automationIdForGrant(current);
    const capability = capabilityForGrant(current);
    if (!automationId || !capability)
      throw new Error('Unattended automation grant scope is invalid.');
    const revoked = current.revokedAt
      ? current
      : await toolRegistryService.revokePermissionGrant(current.id);
    if (!revoked) throw new Error(`Unattended automation grant ${id} could not be revoked.`);
    if (!current.revokedAt) {
      const revokedAt = revoked.revokedAt ?? nowIso();
      await withRegistryMutation(() => {
        const registry = readRegistry();
        writeRegistry(
          sortByUpdate({
            ...registry,
            automations: registry.automations.map((automation) =>
              automation.id === automationId && automation.enabled
                ? { ...automation, enabled: false, updatedAt: revokedAt }
                : automation
            ),
          })
        );
      });
      emitCapabilityStateInvalidation('automations');
    }
    return automationGrantView(revoked, automationId, revoked.sessionId ?? '', capability);
  },
};
