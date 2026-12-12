import { createHash, randomUUID } from 'crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'fs';
import { extname, isAbsolute, relative, resolve, sep } from 'path';
import {
  classifyPermissionRisk,
  parseCommandInput,
  permissionPolicyFingerprint,
  targetKeysFor,
  type PermissionGrant,
  type PermissionRequest,
  type PermissionTarget,
} from '../execution-policy';
import { RESTRICTED_NODE_STDIN_COMMAND, restrictedNodeStdinAvailable } from '../command-executor';
import { toolRegistryService } from '../tool-registry';
import { nowIso } from './registry';
import type {
  AutomationItem,
  AutomationUnattendedAuthorizationPreview,
  AutomationUnattendedGrant,
} from './types';

const MAX_UNATTENDED_GRANT_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
export const UNATTENDED_PREVIEW_TTL_MS = 5 * 60 * 1000;
const MAX_UNATTENDED_ENTRY_BYTES = 10 * 1024 * 1024;
const UNATTENDED_NODE_INTERPRETERS = new Set(['node', 'nodejs']);

function activeUnattendedGrants(
  grants: AutomationUnattendedGrant[],
  now = Date.now()
): AutomationUnattendedGrant[] {
  return grants.filter((grant) => !grant.revokedAt && Date.parse(grant.expiresAt) > now);
}

export function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value) => right.includes(value));
}

export function requiredUnattendedCapability(
  item: Pick<AutomationItem, 'agentPrompt'>
): AutomationUnattendedGrant['capability'] {
  return item.agentPrompt ? 'agent-prompt' : 'shell';
}

export function isNonManualDefinition(
  item: Pick<AutomationItem, 'schedule' | 'triggers'>
): boolean {
  return item.schedule !== 'manual' || Boolean(item.triggers?.length);
}

export function canEnableDefinition(
  item: Pick<AutomationItem, 'id' | 'agentPrompt' | 'schedule' | 'triggers'>,
  grants: AutomationUnattendedGrant[]
): boolean {
  if (!isNonManualDefinition(item)) return true;
  const capability = requiredUnattendedCapability(item);
  return activeUnattendedGrants(grants).some(
    (grant) => grant.automationId === item.id && grant.capability === capability
  );
}

function commandOrigins(command: ReturnType<typeof parseCommandInput> & { ok: true }): string[] {
  const origins = command.command.segments
    .flatMap((segment) => segment.argv)
    .flatMap((value) => {
      try {
        const parsed = new URL(value);
        return ['http:', 'https:', 'ftp:', 'ws:', 'wss:'].includes(parsed.protocol)
          ? [parsed.origin]
          : [];
        // Invalid URL in unattended grant origins is skipped.
      } catch {
        return [];
      }
    });
  return [...new Set(origins)].sort();
}

export interface FileBackedEntryBinding {
  canonicalPath: string;
  bytes: Buffer;
  targets: PermissionTarget[];
}

function readBoundedEntry(canonicalEntry: string): Buffer {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(canonicalEntry, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const entryStat = fstatSync(descriptor);
    if (!entryStat.isFile() || entryStat.size > MAX_UNATTENDED_ENTRY_BYTES) {
      throw new Error('Unattended interpreter entry must be a bounded regular file.');
    }
    const buffer = Buffer.allocUnsafe(MAX_UNATTENDED_ENTRY_BYTES + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const count = readSync(descriptor, buffer, bytesRead, buffer.length - bytesRead, null);
      if (count === 0) break;
      bytesRead += count;
    }
    if (bytesRead > MAX_UNATTENDED_ENTRY_BYTES) {
      throw new Error('Unattended interpreter entry must be a bounded regular file.');
    }
    return Buffer.from(buffer.subarray(0, bytesRead));
  } catch (error) {
    if (error instanceof Error && error.message.includes('bounded regular file')) throw error;
    throw new Error('Unattended interpreter entry file is unavailable.');
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function fileBackedEntryBinding(
  command: ReturnType<typeof parseCommandInput> & { ok: true },
  workspaceRoot: string
): FileBackedEntryBinding {
  if (!restrictedNodeStdinAvailable()) {
    throw new Error('Restricted Node stdin execution is unavailable on this runtime.');
  }
  const executable = command.command.executables[0];
  if (
    command.command.executables.length !== 1 ||
    command.command.segments.length !== 1 ||
    command.command.redirects.length > 0 ||
    command.command.substitutions.length > 0 ||
    !executable ||
    executable.wrapper ||
    !UNATTENDED_NODE_INTERPRETERS.has(executable.name) ||
    executable.path !== executable.name ||
    executable.argv.length !== 2 ||
    executable.argv[1].startsWith('-')
  ) {
    throw new Error(
      'Durable unattended shell execution supports only a direct self-contained Node entry.'
    );
  }

  let canonicalWorkspace: string;
  try {
    canonicalWorkspace = realpathSync(workspaceRoot);
  } catch {
    throw new Error('Automation workspace cannot be canonicalized for unattended authorization.');
  }

  const entryArgument = executable.argv[1];
  const candidate = isAbsolute(entryArgument)
    ? entryArgument
    : resolve(canonicalWorkspace, entryArgument);
  let canonicalEntry: string;
  try {
    canonicalEntry = realpathSync(candidate);
  } catch {
    throw new Error('Unattended interpreter entry file is unavailable.');
  }
  const workspaceRelative = relative(canonicalWorkspace, canonicalEntry);
  if (
    workspaceRelative === '' ||
    workspaceRelative === '..' ||
    workspaceRelative.startsWith(`..${sep}`) ||
    isAbsolute(workspaceRelative)
  ) {
    throw new Error('Unattended interpreter entry must be inside the authorized workspace.');
  }
  const entryExtension = extname(canonicalEntry).toLowerCase();
  if (entryExtension !== '.mjs' && entryExtension !== '.cjs') {
    throw new Error('Unattended Node entries require an explicit .mjs or .cjs file.');
  }
  const entryBytes = readBoundedEntry(canonicalEntry);
  const digest = createHash('sha256').update(entryBytes).digest('hex');
  return {
    canonicalPath: canonicalEntry,
    bytes: entryBytes,
    targets: [
      {
        kind: 'path' as const,
        value: canonicalEntry,
        normalizedValue: canonicalEntry,
        access: 'execute' as const,
      },
      {
        kind: 'resource' as const,
        value: `sha256:${digest}`,
        normalizedValue: `sha256:${digest}`,
        access: 'execute' as const,
      },
    ],
  };
}

export function promptFingerprint(prompt: string): string {
  return createHash('sha256').update(prompt.normalize('NFKC').trim()).digest('hex');
}

function canonicalHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function validateUnattendedExpiry(expiresAt: string, now = Date.now()): void {
  if (!expiresAt) throw new Error('Unattended grant expiration is required.');
  const expiration = Date.parse(expiresAt);
  const duration = expiration - now;
  if (!Number.isFinite(expiration) || duration <= 0) {
    throw new Error('Unattended grant expiration must be in the future.');
  }
  if (duration > MAX_UNATTENDED_GRANT_DURATION_MS) {
    throw new Error('Unattended grants cannot exceed 30 days.');
  }
}

function automationDefinitionFingerprint(
  automation: AutomationItem,
  capability: AutomationUnattendedGrant['capability']
): string {
  return canonicalHash(
    capability === 'agent-prompt'
      ? { capability, prompt: automation.agentPrompt?.normalize('NFKC').trim() ?? '' }
      : { capability, command: automation.command.normalize('NFKC').trim() }
  );
}

function previewFingerprint(input: {
  automationId: string;
  sessionId: string;
  projectId: string;
  workspaceRoot: string;
  capability: AutomationUnattendedGrant['capability'];
  grant: PermissionGrant;
  definitionFingerprint: string;
  expiresAt: string;
}): string {
  return canonicalHash({
    automationId: input.automationId,
    sessionId: input.sessionId,
    projectId: input.projectId,
    workspaceRoot: input.workspaceRoot,
    capability: input.capability,
    surfaces: [...input.grant.surfaces].sort(),
    ruleKey: input.grant.ruleKey,
    targetKeys: [...input.grant.targetKeys].sort(),
    networkOrigins: [...input.grant.networkOrigins].sort(),
    policyVersion: input.grant.policyVersion,
    policyFingerprint: input.grant.policyFingerprint,
    definitionFingerprint: input.definitionFingerprint,
    expiresAt: input.expiresAt,
  });
}

export function buildAuthorizationPreview(input: {
  automation: AutomationItem;
  sessionId: string;
  projectId: string;
  workspaceRoot: string;
  capability: AutomationUnattendedGrant['capability'];
  expiresAt: string;
  nowMs: number;
}): AutomationUnattendedAuthorizationPreview {
  const grantInput = {
    automation: input.automation,
    sessionId: input.sessionId,
    projectId: input.projectId,
    workspaceRoot: input.workspaceRoot,
    expiresAt: input.expiresAt,
  };
  const grant =
    input.capability === 'agent-prompt'
      ? buildUnattendedAgentGrant(grantInput)
      : buildUnattendedShellGrant(grantInput);
  const definitionFingerprint = automationDefinitionFingerprint(input.automation, input.capability);
  return {
    previewId: `automation-preview-${randomUUID()}`,
    automationId: input.automation.id,
    sessionId: input.sessionId,
    projectId: input.projectId,
    workspaceRoot: input.workspaceRoot,
    capability: input.capability,
    surfaces: [...grant.surfaces],
    ruleKey: grant.ruleKey,
    targetKeys: [...grant.targetKeys],
    networkOrigins: [...grant.networkOrigins],
    policyVersion: grant.policyVersion,
    policyFingerprint: grant.policyFingerprint,
    definitionFingerprint,
    previewFingerprint: previewFingerprint({
      automationId: input.automation.id,
      sessionId: input.sessionId,
      projectId: input.projectId,
      workspaceRoot: input.workspaceRoot,
      capability: input.capability,
      grant,
      definitionFingerprint,
      expiresAt: input.expiresAt,
    }),
    expiresAt: input.expiresAt,
    previewExpiresAt: new Date(input.nowMs + UNATTENDED_PREVIEW_TTL_MS).toISOString(),
  };
}

export function buildUnattendedShellGrantBinding(input: {
  automation: AutomationItem;
  sessionId: string;
  projectId: string;
  workspaceRoot: string;
  expiresAt: string;
}): { grant: PermissionGrant; entry: FileBackedEntryBinding } {
  const original = parseCommandInput(input.automation.command);
  if (!original.ok) throw new Error(`Automation command cannot be authorized: ${original.reason}`);
  const restricted = parseCommandInput(RESTRICTED_NODE_STDIN_COMMAND);
  if (!restricted.ok) throw new Error('Restricted Node stdin command is unavailable.');
  const acknowledgement = toolRegistryService.getRunMode();
  const entry = fileBackedEntryBinding(original, input.workspaceRoot);
  const targets: PermissionTarget[] = [
    {
      kind: 'tool',
      value: 'run_commands',
      normalizedValue: 'run_commands',
      access: 'execute',
    },
    {
      kind: 'command',
      value: restricted.command.display,
      normalizedValue: restricted.command.redactedDisplay.normalize('NFKC').trim(),
      access: 'execute',
    },
    {
      kind: 'resource',
      value: `automation:${input.automation.id}`,
      normalizedValue: `automation:${input.automation.id}`,
      access: 'execute',
    },
    ...entry.targets,
  ];
  const policyFingerprint = permissionPolicyFingerprint(acknowledgement.profile);
  const request: PermissionRequest = {
    requestId: `automation-grant-preview:${input.automation.id}`,
    sessionId: input.sessionId,
    runId: `automation-grant-preview:${input.automation.id}`,
    toolCallId: `automation-grant-preview:${input.automation.id}`,
    surface: 'shell',
    action: 'execute',
    targets,
    source: 'automation',
    environment: 'local',
    runMode: acknowledgement.runMode,
    workspaceRoot: input.workspaceRoot,
    projectId: input.projectId,
    automationId: input.automation.id,
    policyVersion: acknowledgement.policyVersion,
    policyFingerprint,
    networkOrigins: commandOrigins(restricted),
    command: restricted.command,
    toolName: 'run_commands',
  };
  const targetKeys = targetKeysFor(request);
  if (!targetKeys?.length) throw new Error('Automation authorization targets are invalid.');
  return {
    grant: {
      id: `automation-permission-${randomUUID()}`,
      scope: 'unattended',
      sessionId: input.sessionId,
      projectId: input.projectId,
      workspaceRoot: input.workspaceRoot,
      surfaces: ['shell'],
      ruleKey: classifyPermissionRisk(request).ruleId,
      targetKeys,
      networkOrigins: request.networkOrigins ?? [],
      createdBy: `user:${input.sessionId}`,
      grantedAt: nowIso(),
      expiresAt: input.expiresAt,
      policyVersion: acknowledgement.policyVersion,
      policyFingerprint,
    },
    entry,
  };
}

export function buildUnattendedShellGrant(
  input: Parameters<typeof buildUnattendedShellGrantBinding>[0]
): PermissionGrant {
  return buildUnattendedShellGrantBinding(input).grant;
}

export function buildUnattendedAgentGrant(input: {
  automation: AutomationItem;
  sessionId: string;
  projectId: string;
  workspaceRoot: string;
  expiresAt: string;
}): PermissionGrant {
  const prompt = input.automation.agentPrompt?.trim();
  if (!prompt) throw new Error('Automation Agent prompt is required.');
  const acknowledgement = toolRegistryService.getRunMode();
  const fingerprint = promptFingerprint(prompt);
  const targets: PermissionTarget[] = [
    {
      kind: 'tool',
      value: 'automation_subagent_prompt',
      normalizedValue: 'automation_subagent_prompt',
      access: 'execute',
    },
    {
      kind: 'resource',
      value: `automation:${input.automation.id}`,
      normalizedValue: `automation:${input.automation.id}`,
      access: 'execute',
    },
    {
      kind: 'resource',
      value: `agent-prompt:${fingerprint}`,
      normalizedValue: `agent-prompt:${fingerprint}`,
      access: 'execute',
    },
  ];
  const policyFingerprint = permissionPolicyFingerprint(acknowledgement.profile);
  const request: PermissionRequest = {
    requestId: `automation-grant-preview:${input.automation.id}`,
    sessionId: input.sessionId,
    runId: `automation-grant-preview:${input.automation.id}`,
    toolCallId: `automation-grant-preview:${input.automation.id}`,
    surface: 'subagent',
    action: 'execute',
    targets,
    source: 'automation',
    environment: 'local',
    runMode: acknowledgement.runMode,
    workspaceRoot: input.workspaceRoot,
    projectId: input.projectId,
    automationId: input.automation.id,
    policyVersion: acknowledgement.policyVersion,
    policyFingerprint,
    networkOrigins: [],
    toolName: 'automation_subagent_prompt',
  };
  const targetKeys = targetKeysFor(request);
  if (!targetKeys?.length) throw new Error('Automation authorization targets are invalid.');
  return {
    id: `automation-permission-${randomUUID()}`,
    scope: 'unattended',
    sessionId: input.sessionId,
    projectId: input.projectId,
    workspaceRoot: input.workspaceRoot,
    surfaces: ['subagent'],
    ruleKey: classifyPermissionRisk(request).ruleId,
    targetKeys,
    networkOrigins: [],
    createdBy: `user:${input.sessionId}`,
    grantedAt: nowIso(),
    expiresAt: input.expiresAt,
    policyVersion: acknowledgement.policyVersion,
    policyFingerprint,
  };
}

export function automationGrantView(
  grant: PermissionGrant,
  automationId: string,
  sessionId: string,
  capability: AutomationUnattendedGrant['capability'],
  classification?: { active: boolean; reason?: string }
): AutomationUnattendedGrant {
  const fallbackReason = grant.revokedAt
    ? 'grant.revoked'
    : !grant.expiresAt || Date.parse(grant.expiresAt) <= Date.now()
      ? 'grant.expired'
      : undefined;
  const active = classification?.active ?? !fallbackReason;
  const inactiveReason = classification?.reason ?? fallbackReason;
  return {
    id: grant.id,
    automationId,
    sessionId,
    projectId: grant.projectId ?? '',
    workspaceRoot: grant.workspaceRoot ?? '',
    capability,
    grantedAt: grant.grantedAt,
    expiresAt: grant.expiresAt ?? '',
    ...(grant.revokedAt ? { revokedAt: grant.revokedAt } : {}),
    surfaces: [...grant.surfaces],
    ruleKey: grant.ruleKey,
    targetKeys: [...grant.targetKeys],
    networkOrigins: [...grant.networkOrigins],
    createdBy: grant.createdBy,
    policyVersion: grant.policyVersion,
    policyFingerprint: grant.policyFingerprint,
    active,
    ...(inactiveReason ? { inactiveReason } : {}),
  };
}

export function classifyAutomationGrant(
  grant: PermissionGrant,
  automation: AutomationItem | undefined,
  capability: AutomationUnattendedGrant['capability']
): { active: boolean; reason?: string } {
  if (grant.revokedAt) return { active: false, reason: 'grant.revoked' };
  if (!grant.expiresAt || Date.parse(grant.expiresAt) <= Date.now()) {
    return { active: false, reason: 'grant.expired' };
  }
  if (!automation) return { active: false, reason: 'grant.definition-missing' };
  if (!grant.sessionId || !grant.projectId || !grant.workspaceRoot) {
    return { active: false, reason: 'grant.owner' };
  }
  if (requiredUnattendedCapability(automation) !== capability) {
    return { active: false, reason: 'grant.target' };
  }
  let expected: PermissionGrant;
  try {
    const input = {
      automation,
      sessionId: grant.sessionId,
      projectId: grant.projectId,
      workspaceRoot: grant.workspaceRoot,
      expiresAt: grant.expiresAt,
    };
    expected =
      capability === 'agent-prompt'
        ? buildUnattendedAgentGrant(input)
        : buildUnattendedShellGrant(input);
    // Malformed grant target cannot be authorized; fail closed.
  } catch {
    return { active: false, reason: 'grant.target' };
  }
  if (!sameStringSet(grant.surfaces, expected.surfaces)) {
    return { active: false, reason: 'grant.surface' };
  }
  if (grant.ruleKey !== expected.ruleKey) return { active: false, reason: 'grant.rule' };
  if (!sameStringSet(grant.targetKeys, expected.targetKeys)) {
    return { active: false, reason: 'grant.target' };
  }
  if (!sameStringSet(grant.networkOrigins, expected.networkOrigins)) {
    return { active: false, reason: 'grant.network-origin' };
  }
  if (grant.policyVersion !== expected.policyVersion) {
    return { active: false, reason: 'grant.policy-version' };
  }
  if (grant.policyFingerprint !== expected.policyFingerprint) {
    return { active: false, reason: 'grant.policy-fingerprint' };
  }
  return { active: true };
}

export function automationIdForGrant(grant: PermissionGrant): string | undefined {
  const prefix = 'resource:automation:';
  const target = grant.targetKeys.find((key) => key.startsWith(prefix));
  const automationId = target?.slice(prefix.length).trim();
  return automationId || undefined;
}

export function capabilityForGrant(
  grant: PermissionGrant
): AutomationUnattendedGrant['capability'] | undefined {
  if (grant.surfaces.length === 1 && grant.surfaces[0] === 'shell') return 'shell';
  if (grant.surfaces.length === 1 && grant.surfaces[0] === 'subagent') return 'agent-prompt';
  return undefined;
}

export function exactLegacyGrant(
  legacy: AutomationUnattendedGrant,
  automation: AutomationItem
): PermissionGrant | undefined {
  if (
    !legacy.sessionId ||
    !legacy.projectId ||
    !legacy.workspaceRoot ||
    !legacy.expiresAt ||
    !legacy.surfaces ||
    !legacy.ruleKey ||
    !legacy.targetKeys ||
    !legacy.networkOrigins ||
    !legacy.createdBy ||
    !legacy.policyVersion ||
    !legacy.policyFingerprint
  ) {
    return undefined;
  }
  const input = {
    automation,
    sessionId: legacy.sessionId,
    projectId: legacy.projectId,
    workspaceRoot: legacy.workspaceRoot,
    expiresAt: legacy.expiresAt,
  };
  const expected =
    legacy.capability === 'agent-prompt'
      ? buildUnattendedAgentGrant(input)
      : buildUnattendedShellGrant(input);
  if (
    legacy.ruleKey !== expected.ruleKey ||
    legacy.policyVersion !== expected.policyVersion ||
    legacy.policyFingerprint !== expected.policyFingerprint ||
    !sameStringSet(legacy.surfaces, expected.surfaces) ||
    !sameStringSet(legacy.targetKeys, expected.targetKeys) ||
    !sameStringSet(legacy.networkOrigins, expected.networkOrigins)
  ) {
    return undefined;
  }
  return {
    ...expected,
    id: legacy.id,
    grantedAt: legacy.grantedAt,
    createdBy: legacy.createdBy,
    ...(legacy.revokedAt ? { revokedAt: legacy.revokedAt } : {}),
  };
}

export function legacyGrantShapeReason(legacy: AutomationUnattendedGrant): string | undefined {
  if (legacy.capability !== 'shell' && legacy.capability !== 'agent-prompt') {
    return 'legacy-capability-unknown';
  }
  if (
    !legacy.sessionId ||
    !legacy.projectId ||
    !isAbsolute(legacy.workspaceRoot) ||
    !legacy.surfaces ||
    !legacy.ruleKey ||
    !legacy.targetKeys ||
    !legacy.networkOrigins ||
    !legacy.policyVersion ||
    !legacy.policyFingerprint
  ) {
    return legacy.capability === 'agent-prompt'
      ? 'legacy-agent-effects-unknown'
      : 'legacy-scope-not-verifiable';
  }
  const grantedAt = Date.parse(legacy.grantedAt);
  if (!Number.isFinite(grantedAt) || grantedAt > Date.now()) return 'legacy-issued-at-invalid';
  const expiresAt = Date.parse(legacy.expiresAt);
  if (
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now() ||
    expiresAt <= grantedAt ||
    expiresAt - grantedAt > MAX_UNATTENDED_GRANT_DURATION_MS
  ) {
    return 'legacy-expiry-invalid';
  }
  if (legacy.createdBy !== `user:${legacy.sessionId}`) return 'legacy-creator-invalid';
  return undefined;
}
