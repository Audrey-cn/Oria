import * as path from 'path';
import { parseCommandInput } from './command-parser';
import type {
  ParsedCommand,
  PermissionDecision,
  PermissionRequest,
  PermissionTarget,
  PermissionTargetKind,
} from './types';

export interface CapabilityResolution {
  available: boolean;
  ruleId: string;
  reason: string;
  recoveryAction?: PermissionDecision['recoveryAction'];
}

export type CapabilityResolver = (
  request: PermissionRequest
) => CapabilityResolution | Promise<CapabilityResolution>;

export type RequestNormalizationResult =
  { ok: true; request: PermissionRequest } | { ok: false; decision: PermissionDecision };

const SURFACES = new Set(['shell', 'file', 'network', 'browser', 'desktop', 'mcp', 'subagent']);
const SOURCES = new Set(['interactive', 'automation', 'subagent']);
const ENVIRONMENTS = new Set(['local', 'container', 'remote']);
const RUN_MODES = new Set(['strict', 'standard', 'free', 'full-auto']);
const TARGET_KINDS = new Set<PermissionTargetKind>([
  'path',
  'url',
  'host',
  'process',
  'service',
  'tool',
  'resource',
  'command',
  'unknown',
]);
const TARGET_ACCESS = new Set(['read', 'write', 'execute', 'connect', 'control']);
const SEGMENT_OPERATORS = new Set(['start', ';', 'newline', '&&', '||', '|', '&']);
const REDIRECT_OPERATORS = new Set([
  '<',
  '<<',
  '<<<',
  '>',
  '>>',
  '<>',
  '>|',
  '>&',
  '<&',
  '&>',
  '&>>',
]);
const SUBSTITUTION_KINDS = new Set(['command', 'backtick']);

function invalidRequest(): RequestNormalizationResult {
  return {
    ok: false,
    decision: {
      decision: 'unavailable',
      ruleId: 'invalid-request',
      risk: 'safe',
      reason: 'Permission request is invalid.',
      decisionSource: 'capability',
      recoverable: false,
    },
  };
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isNonnegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === 'string');
}

function isParsedCommand(value: unknown): value is ParsedCommand {
  if (!isRecord(value)) return false;
  if (
    (value.sourceKind !== 'shell' && value.sourceKind !== 'structured') ||
    !nonempty(value.source) ||
    !nonempty(value.display) ||
    typeof value.redactedDisplay !== 'string' ||
    (value.cwd !== undefined && typeof value.cwd !== 'string') ||
    (value.argv !== undefined && !isStringArray(value.argv)) ||
    !isNonnegativeInteger(value.tokenCount) ||
    !isNonnegativeInteger(value.maxDepth) ||
    !Array.isArray(value.segments) ||
    !Array.isArray(value.executables) ||
    !Array.isArray(value.redirects) ||
    !Array.isArray(value.substitutions) ||
    !Array.isArray(value.ambiguities)
  ) {
    return false;
  }
  const segmentCount = value.segments.length;
  if (value.sourceKind === 'structured' && (!value.argv || value.argv.length === 0)) return false;
  if (
    !value.segments.every(
      (segment) =>
        isRecord(segment) &&
        SEGMENT_OPERATORS.has(segment.operator as string) &&
        typeof segment.source === 'string' &&
        isStringArray(segment.argv) &&
        isStringRecord(segment.assignments)
    )
  ) {
    return false;
  }
  if (
    !value.executables.every(
      (executable) =>
        isRecord(executable) &&
        nonempty(executable.name) &&
        nonempty(executable.path) &&
        isStringArray(executable.argv) &&
        isNonnegativeInteger(executable.segmentIndex) &&
        executable.segmentIndex < segmentCount &&
        (executable.wrapper === undefined || typeof executable.wrapper === 'boolean')
    )
  ) {
    return false;
  }
  if (
    !value.redirects.every(
      (redirect) =>
        isRecord(redirect) &&
        REDIRECT_OPERATORS.has(redirect.operator as string) &&
        nonempty(redirect.target) &&
        (redirect.fileDescriptor === undefined || isNonnegativeInteger(redirect.fileDescriptor))
    )
  ) {
    return false;
  }
  if (
    !value.substitutions.every(
      (substitution) =>
        isRecord(substitution) &&
        SUBSTITUTION_KINDS.has(substitution.kind as string) &&
        typeof substitution.source === 'string' &&
        isNonnegativeInteger(substitution.depth)
    ) ||
    value.ambiguities.length !== 0
  ) {
    return false;
  }
  return true;
}

function canonicalCommand(command: ParsedCommand): ParsedCommand | null {
  const parsed =
    command.sourceKind === 'shell'
      ? parseCommandInput(command.source)
      : parseCommandInput({
          command: command.argv?.[0] ?? '',
          args: command.argv?.slice(1),
          ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
        });
  return parsed.ok ? parsed.command : null;
}

function canonicalUrl(value: string): string | null {
  try {
    const parsed = new URL(value.normalize('NFKC').trim());
    if (!['http:', 'https:', 'ftp:', 'ws:', 'wss:'].includes(parsed.protocol)) return null;
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function canonicalOrigin(value: string): string | null {
  try {
    const parsed = new URL(value.normalize('NFKC').trim());
    if (!['http:', 'https:', 'ftp:', 'ws:', 'wss:'].includes(parsed.protocol)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function canonicalPath(value: string, workspaceRoot: string | undefined): string | null {
  const normalized = value.normalize('NFKC').trim();
  if (!normalized) return null;
  if (path.isAbsolute(normalized)) return path.normalize(normalized);
  if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) return null;
  return path.resolve(workspaceRoot, normalized);
}

function canonicalTargetValue(
  kind: PermissionTargetKind,
  value: string,
  workspaceRoot: string | undefined
): string | null {
  if (kind === 'url') return canonicalUrl(value);
  if (kind === 'path') return canonicalPath(value, workspaceRoot);
  const normalized = value.normalize('NFKC').trim();
  if (!normalized) return null;
  if (kind === 'host' || kind === 'service' || kind === 'tool' || kind === 'process') {
    return normalized.toLocaleLowerCase('en-US');
  }
  return normalized;
}

function normalizeTarget(
  value: unknown,
  workspaceRoot: string | undefined
): PermissionTarget | null {
  if (!isRecord(value) || !TARGET_KINDS.has(value.kind as PermissionTargetKind)) return null;
  if (!nonempty(value.value)) return null;
  if (value.access !== undefined && !TARGET_ACCESS.has(value.access as string)) return null;
  if (
    value.metadata !== undefined &&
    (!isRecord(value.metadata) ||
      Object.values(value.metadata).some(
        (item) => !['string', 'number', 'boolean'].includes(typeof item)
      ))
  ) {
    return null;
  }
  const kind = value.kind as PermissionTargetKind;
  const normalizedValue = canonicalTargetValue(kind, value.value, workspaceRoot);
  if (!normalizedValue) return null;
  return {
    kind,
    value: value.value,
    normalizedValue,
    ...(value.access === undefined ? {} : { access: value.access as PermissionTarget['access'] }),
    ...(value.metadata === undefined
      ? {}
      : {
          metadata: Object.freeze({
            ...(value.metadata as Record<string, string | number | boolean>),
          }),
        }),
  };
}

function normalizeRequestUnchecked(input: unknown): RequestNormalizationResult {
  if (!isRecord(input)) return invalidRequest();
  if (
    !nonempty(input.requestId) ||
    !nonempty(input.sessionId) ||
    !nonempty(input.runId) ||
    !nonempty(input.toolCallId) ||
    !SURFACES.has(input.surface as string) ||
    !nonempty(input.action) ||
    !SOURCES.has(input.source as string) ||
    !ENVIRONMENTS.has(input.environment as string) ||
    !RUN_MODES.has(input.runMode as string) ||
    !Array.isArray(input.targets)
  ) {
    return invalidRequest();
  }
  if (input.workspaceRoot !== undefined && !nonempty(input.workspaceRoot)) return invalidRequest();
  const workspaceRoot =
    input.workspaceRoot === undefined
      ? undefined
      : (canonicalPath(input.workspaceRoot, undefined) ?? undefined);
  if (input.workspaceRoot !== undefined && !workspaceRoot) return invalidRequest();
  if (input.surface === 'shell' && !isParsedCommand(input.command)) return invalidRequest();
  if (input.command !== undefined && !isParsedCommand(input.command)) return invalidRequest();
  if (input.toolName !== undefined && !nonempty(input.toolName)) return invalidRequest();
  for (const field of ['projectId', 'automationId', 'policyVersion', 'policyFingerprint']) {
    if (input[field] !== undefined && !nonempty(input[field])) return invalidRequest();
  }
  if (
    input.networkOrigins !== undefined &&
    (!Array.isArray(input.networkOrigins) ||
      input.networkOrigins.some((origin) => !nonempty(origin)))
  ) {
    return invalidRequest();
  }
  const command = input.command === undefined ? undefined : canonicalCommand(input.command);
  if (input.command !== undefined && !command) return invalidRequest();
  const rawNetworkOrigins =
    input.networkOrigins === undefined
      ? undefined
      : input.networkOrigins.map((origin) => canonicalOrigin(origin as string));
  if (rawNetworkOrigins?.some((origin) => origin === null)) return invalidRequest();
  const networkOrigins =
    rawNetworkOrigins === undefined ? undefined : [...new Set(rawNetworkOrigins as string[])];
  const projectId = input.projectId as string | undefined;
  const automationId = input.automationId as string | undefined;
  const policyVersion = input.policyVersion as string | undefined;
  const policyFingerprint = input.policyFingerprint as string | undefined;

  const targets = input.targets.map((target) => normalizeTarget(target, workspaceRoot));
  if (targets.some((target) => target === null)) return invalidRequest();
  let normalizedTargets = targets as PermissionTarget[];
  if (input.surface === 'shell' && command) {
    const commandTarget: PermissionTarget = {
      kind: 'command',
      value: command.display,
      normalizedValue: command.redactedDisplay.normalize('NFKC').trim(),
      access: 'execute',
    };
    if (normalizedTargets.length === 0) {
      normalizedTargets = [commandTarget];
    } else if (normalizedTargets.some((target) => target.kind === 'command')) {
      normalizedTargets = normalizedTargets.map((target) =>
        target.kind === 'command' ? commandTarget : target
      );
    }
  }

  return {
    ok: true,
    request: {
      ...input,
      requestId: input.requestId.trim(),
      sessionId: input.sessionId.trim(),
      runId: input.runId.trim(),
      toolCallId: input.toolCallId.trim(),
      surface: input.surface as PermissionRequest['surface'],
      action: input.action.normalize('NFKC').trim(),
      targets: normalizedTargets,
      source: input.source as PermissionRequest['source'],
      environment: input.environment as PermissionRequest['environment'],
      runMode: input.runMode as PermissionRequest['runMode'],
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(projectId === undefined ? {} : { projectId: projectId.normalize('NFKC').trim() }),
      ...(automationId === undefined
        ? {}
        : { automationId: automationId.normalize('NFKC').trim() }),
      ...(policyVersion === undefined
        ? {}
        : { policyVersion: policyVersion.normalize('NFKC').trim() }),
      ...(policyFingerprint === undefined
        ? {}
        : { policyFingerprint: policyFingerprint.normalize('NFKC').trim() }),
      ...(networkOrigins === undefined ? {} : { networkOrigins }),
      ...(command === undefined ? {} : { command }),
      ...(input.toolName === undefined
        ? {}
        : { toolName: input.toolName.normalize('NFKC').trim() }),
    } as PermissionRequest,
  };
}

export function normalizeRequest(input: unknown): RequestNormalizationResult {
  try {
    return normalizeRequestUnchecked(input);
  } catch {
    return invalidRequest();
  }
}

export async function resolveCapability(
  request: PermissionRequest,
  resolver?: CapabilityResolver
): Promise<CapabilityResolution> {
  if (!resolver) {
    return {
      available: true,
      ruleId: 'capability.available',
      reason: 'Required capability is available.',
    };
  }
  try {
    const result = await resolver(request);
    if (
      !result ||
      typeof result.available !== 'boolean' ||
      !nonempty(result.ruleId) ||
      !nonempty(result.reason)
    ) {
      throw new Error('Malformed capability result.');
    }
    return result;
  } catch {
    return {
      available: false,
      ruleId: 'capability.resolver-error',
      reason: 'Capability availability could not be determined.',
    };
  }
}
