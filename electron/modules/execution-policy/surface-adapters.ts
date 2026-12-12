import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { normalizeCommandInput, renderCommandForValidation } from '../../shared/command-input';
import type {
  CuaDriverPermissionState,
  CuaDriverPermissionUnknownReason,
} from '../computer-use/cua-driver-runtime';
import { parseCommandInput } from './command-parser';
import type { CapabilityResolution, CapabilityResolver } from './request-normalizer';
import type {
  ParsedCommand,
  PermissionDecision,
  PermissionRequest,
  PermissionSurface,
  PermissionTarget,
  PermissionTargetKind,
} from './types';

export type McpDeclaredEffect = 'read' | 'write' | 'destructive';

export function mcpDeclaredEffect(annotations?: {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}): McpDeclaredEffect {
  if (annotations?.destructiveHint === true) return 'destructive';
  if (annotations?.readOnlyHint === true) return 'read';
  return 'write';
}

export interface TrustedMcpSurfaceFacts {
  serverId: string;
  toolName: string;
  effect: McpDeclaredEffect;
  connectionState: 'connecting' | 'connected' | 'disconnected' | 'error' | 'auth-required';
}

export interface TrustedBrowserSurfaceFacts {
  currentUrl?: string;
  runtimeAvailable?: boolean;
}

export interface TrustedDesktopSurfaceFacts {
  runtimeAvailable?: boolean;
  serviceConnected?: boolean;
  tccRequired?: boolean;
  accessibility?: CuaDriverPermissionState;
  screenRecording?: CuaDriverPermissionState;
  tccUnknownReason?: CuaDriverPermissionUnknownReason;
}

export interface TrustedSubagentSurfaceFacts {
  rootSessionId: string;
  rootRunId: string;
  childSessionId: string;
  childRunId: string;
  active: boolean;
  allowedSurfaces: readonly PermissionSurface[];
}

type ActiveSubagentRoot = Readonly<{
  rootSessionId: string;
  rootRunId: string;
  generation: object;
  handles: Set<string>;
}>;

type IssuedSubagentBoundary = Readonly<{
  facts: TrustedSubagentSurfaceFacts;
  generation?: object;
  handleId?: string;
}>;

class SubagentPermissionBoundaryAuthority {
  private activeRoot?: ActiveSubagentRoot;
  private readonly issued = new WeakMap<object, IssuedSubagentBoundary>();
  private readonly handles = new Map<string, IssuedSubagentBoundary>();

  activateRoot(rootSessionId: string, rootRunId: string): void {
    if (
      this.activeRoot?.rootSessionId === rootSessionId &&
      this.activeRoot.rootRunId === rootRunId
    ) {
      return;
    }
    if (this.activeRoot) this.revokeRoot(this.activeRoot.rootSessionId, this.activeRoot.rootRunId);
    this.activeRoot = Object.freeze({
      rootSessionId,
      rootRunId,
      generation: {},
      handles: new Set<string>(),
    });
  }

  revokeRoot(rootSessionId: string, rootRunId: string): boolean {
    if (
      this.activeRoot?.rootSessionId !== rootSessionId ||
      this.activeRoot.rootRunId !== rootRunId
    ) {
      return false;
    }
    for (const handleId of this.activeRoot.handles) this.handles.delete(handleId);
    this.activeRoot = undefined;
    return true;
  }

  issue(facts: TrustedSubagentSurfaceFacts): TrustedSubagentSurfaceFacts {
    const boundary = Object.freeze({
      ...facts,
      allowedSurfaces: Object.freeze([...facts.allowedSurfaces]),
    });
    const activeRoot = this.activeRoot;
    const live =
      activeRoot?.rootSessionId === facts.rootSessionId && activeRoot.rootRunId === facts.rootRunId;
    const issued: IssuedSubagentBoundary = {
      facts: boundary,
      ...(live
        ? { generation: activeRoot.generation, handleId: `subagent-boundary-${randomUUID()}` }
        : {}),
    };
    this.issued.set(boundary, issued);
    if (issued.handleId && activeRoot) {
      this.handles.set(issued.handleId, issued);
      activeRoot.handles.add(issued.handleId);
    }
    return boundary;
  }

  read(value: unknown): TrustedSubagentSurfaceFacts | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const issued = this.issued.get(value);
    const activeRoot = this.activeRoot;
    if (
      !issued?.generation ||
      !activeRoot ||
      issued.generation !== activeRoot.generation ||
      issued.facts.active !== true ||
      issued.facts.rootSessionId !== activeRoot.rootSessionId ||
      issued.facts.rootRunId !== activeRoot.rootRunId
    ) {
      return undefined;
    }
    return issued.facts;
  }

  capability(
    value: unknown,
    surface: PermissionSurface
  ): { facts: TrustedSubagentSurfaceFacts; handleId: string } | undefined {
    const facts = this.read(value);
    if (!facts || !facts.allowedSurfaces.includes(surface)) return undefined;
    const issued = this.issued.get(value as object);
    if (!issued?.handleId || this.handles.get(issued.handleId) !== issued) return undefined;
    return { facts, handleId: issued.handleId };
  }

  isCapabilityActive(input: {
    handleId: string;
    rootSessionId: string;
    rootRunId: string;
    childRunId: string;
    surface: PermissionSurface;
  }): boolean {
    const issued = this.handles.get(input.handleId);
    return Boolean(
      issued &&
      this.read(issued.facts) &&
      issued.facts.rootSessionId === input.rootSessionId &&
      issued.facts.rootRunId === input.rootRunId &&
      issued.facts.childRunId === input.childRunId &&
      issued.facts.allowedSurfaces.includes(input.surface)
    );
  }
}

/** Main-process lifetime authority for interactive root delegation ceilings. */
export const subagentPermissionBoundaryAuthority = new SubagentPermissionBoundaryAuthority();

/** Minted only by the main-process delegation coordinator/host chain. */
export function issueTrustedSubagentBoundary(
  facts: TrustedSubagentSurfaceFacts
): TrustedSubagentSurfaceFacts {
  return subagentPermissionBoundaryAuthority.issue(facts);
}

/** Reject structurally identical metadata unless this process minted its object identity. */
export function readTrustedSubagentBoundary(
  value: unknown
): TrustedSubagentSurfaceFacts | undefined {
  return subagentPermissionBoundaryAuthority.read(value);
}

export interface TrustedPermissionSurfaceFacts {
  browser?: TrustedBrowserSurfaceFacts;
  desktop?: TrustedDesktopSurfaceFacts;
  mcp?: TrustedMcpSurfaceFacts;
  subagent?: TrustedSubagentSurfaceFacts;
}

export interface ToolPermissionSurfaceInput {
  toolName: string;
  input: unknown;
  workspaceRoot?: string;
  riskCategory?: 'read' | 'write' | 'shell' | 'destructive';
  additionalTargets?: readonly PermissionTarget[];
  facts?: TrustedPermissionSurfaceFacts;
}

export interface AdaptedPermissionSurface {
  surface: PermissionSurface;
  action: string;
  targets: PermissionTarget[];
  networkOrigins: string[];
  command?: ParsedCommand;
}

export interface SurfaceCapabilityResolverOptions {
  isExecutableAvailable?: (
    executable: string,
    context: { cwd?: string; environment: NodeJS.ProcessEnv }
  ) => boolean | Promise<boolean>;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

type CapabilityRecoveryAction = Exclude<
  PermissionDecision['recoveryAction'],
  'request-approval' | undefined
>;

const SHELL_TOOLS = new Set(['bash', 'execute_command', 'shell', 'shell.run', 'run_commands']);
const FILE_READ_TOOLS = new Set(['read_files', 'search_codebase', 'filesystem.read']);
const FILE_WRITE_TOOLS = new Set(['edit_file', 'apply_patch', 'filesystem.write']);
const NETWORK_TOOLS = new Set(['fetch_web_content', 'search_web', 'search_github_repositories']);

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function canonicalPath(value: string, workspaceRoot?: string): string {
  const normalized = value.normalize('NFKC').trim();
  if (!normalized) return normalized;
  if (path.isAbsolute(normalized)) return path.normalize(normalized);
  return workspaceRoot && path.isAbsolute(workspaceRoot)
    ? path.resolve(workspaceRoot, normalized)
    : normalized;
}

function canonicalUrl(value: string): { url: string; origin: string } | undefined {
  try {
    const parsed = new URL(value.normalize('NFKC').trim());
    if (!['http:', 'https:', 'ftp:', 'ws:', 'wss:'].includes(parsed.protocol)) return undefined;
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return { url: `${parsed.origin}${parsed.pathname}`, origin: parsed.origin };
  } catch {
    return undefined;
  }
}

function target(
  kind: PermissionTargetKind,
  value: string,
  accessMode: PermissionTarget['access'],
  normalizedValue = value,
  metadata?: PermissionTarget['metadata']
): PermissionTarget {
  return {
    kind,
    value,
    normalizedValue,
    ...(accessMode ? { access: accessMode } : {}),
    ...(metadata ? { metadata: Object.freeze({ ...metadata }) } : {}),
  };
}

function uniqueTargets(targets: readonly PermissionTarget[]): PermissionTarget[] {
  const seen = new Set<string>();
  return targets.filter((item) => {
    const key = JSON.stringify([item.kind, item.normalizedValue, item.access, item.metadata]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function stringsFromPathValue(value: unknown): string[] {
  if (typeof value === 'string' && value.trim()) return [value];
  if (Array.isArray(value)) return value.flatMap(stringsFromPathValue);
  const record = recordOf(value);
  for (const key of ['path', 'file_path', 'filePath']) {
    if (typeof record[key] === 'string' && String(record[key]).trim()) {
      return [String(record[key])];
    }
  }
  return [];
}

function patchPaths(value: unknown): string[] {
  const record = recordOf(value);
  const source =
    typeof value === 'string' ? value : typeof record.input === 'string' ? record.input : '';
  return [...source.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)]
    .map((match) => match[1]?.trim() ?? '')
    .filter(Boolean);
}

function filePaths(toolName: string, input: unknown): string[] {
  if (toolName === 'apply_patch') return patchPaths(input);
  const record = recordOf(input);
  const candidates = [
    record.files,
    record.file_paths,
    record.paths,
    record.path,
    record.file_path,
    record.filePath,
    record.directory,
  ];
  return candidates.flatMap(stringsFromPathValue);
}

function surfaceFor(
  toolName: string,
  riskCategory?: ToolPermissionSurfaceInput['riskCategory']
): PermissionSurface {
  if (SHELL_TOOLS.has(toolName) || riskCategory === 'shell') return 'shell';
  if (FILE_READ_TOOLS.has(toolName) || FILE_WRITE_TOOLS.has(toolName)) return 'file';
  if (NETWORK_TOOLS.has(toolName)) return 'network';
  if (toolName.startsWith('browser_')) return 'browser';
  if (toolName.startsWith('computer_use_') || toolName.startsWith('cua_')) return 'desktop';
  if (/^(?:runSubagent|run_subagent|subagent)/.test(toolName)) return 'subagent';
  if (toolName.startsWith('mcp_')) return 'mcp';
  if (/file|path|directory|folder/i.test(toolName)) return 'file';
  if (/network|http|fetch|web/i.test(toolName)) return 'network';
  return 'mcp';
}

function actionFor(
  surface: PermissionSurface,
  toolName: string,
  riskCategory: ToolPermissionSurfaceInput['riskCategory'],
  facts?: TrustedPermissionSurfaceFacts
): string {
  if (surface === 'shell' || surface === 'subagent') return 'execute';
  if (surface === 'file') {
    return FILE_READ_TOOLS.has(toolName) || riskCategory === 'read' ? 'read' : 'write';
  }
  if (surface === 'network') return 'read';
  if (surface === 'mcp') return facts?.mcp?.effect ?? (riskCategory === 'read' ? 'read' : 'write');
  const prefix =
    surface === 'browser' ? 'browser_' : toolName.startsWith('cua_') ? 'cua_' : 'computer_use_';
  const action = toolName.startsWith(prefix) ? toolName.slice(prefix.length) : '';
  if (action === 'screenshot' || action === 'desktop_screenshot' || action === 'dom_snapshot') {
    return 'read';
  }
  return action || (riskCategory === 'destructive' ? 'delete' : 'control');
}

function commandFor(input: unknown): ParsedCommand | undefined {
  const commands = normalizeCommandInput(input);
  if (commands.length === 0) return undefined;
  const parsed = parseCommandInput(commands.map(renderCommandForValidation).join('\n'));
  return parsed.ok ? parsed.command : undefined;
}

function capabilityMetadata(
  available: boolean,
  ruleId: string,
  reason: string,
  recoveryAction?: CapabilityRecoveryAction
): PermissionTarget['metadata'] {
  return {
    capabilityAvailable: available,
    capabilityRuleId: ruleId,
    capabilityReason: reason,
    ...(recoveryAction ? { capabilityRecoveryAction: recoveryAction } : {}),
  };
}

function capabilityTargets(
  surface: PermissionSurface,
  action: string,
  facts?: TrustedPermissionSurfaceFacts
): PermissionTarget[] {
  const targets: PermissionTarget[] = [];
  if (surface === 'browser' && facts?.browser?.runtimeAvailable === false) {
    targets.push(
      target(
        'resource',
        'browser-runtime',
        'control',
        'browser-runtime',
        capabilityMetadata(
          false,
          'capability.browser-runtime',
          'The browser runtime is not installed or available.',
          'install-tool'
        )
      )
    );
  }
  if (surface === 'desktop' && facts?.desktop) {
    const desktop = facts.desktop;
    if (desktop.serviceConnected === false) {
      targets.push(
        target(
          'service',
          'desktop-control-service',
          'connect',
          'desktop-control-service',
          capabilityMetadata(
            false,
            'capability.desktop-service',
            'The desktop control service is not connected.',
            'connect-service'
          )
        )
      );
    }
    if (desktop.runtimeAvailable === false) {
      targets.push(
        target(
          'resource',
          'desktop-runtime',
          'control',
          'desktop-runtime',
          capabilityMetadata(
            false,
            'capability.desktop-runtime',
            'The desktop control runtime is not installed or available.',
            'install-tool'
          )
        )
      );
    }
    const needsScreenRecording =
      desktop.tccRequired === true && (action === 'read' || action === 'screenshot');
    const needsAccessibility = desktop.tccRequired === true && action !== 'read';
    const tccReason = (
      kind: 'Screen Recording' | 'Accessibility',
      state: CuaDriverPermissionState | undefined
    ): string => {
      if (state === 'denied') return `macOS ${kind} permission is denied.`;
      const detail =
        desktop.tccUnknownReason === 'malformed-output'
          ? 'the permission probe returned malformed output'
          : desktop.tccUnknownReason === 'timed-out'
            ? 'the permission probe timed out'
            : desktop.tccUnknownReason === 'command-failed'
              ? 'the permission probe failed'
              : 'the permission status could not be determined';
      return `macOS ${kind} permission is unknown because ${detail}.`;
    };
    if (needsScreenRecording && desktop.screenRecording !== 'granted') {
      targets.push(
        target(
          'resource',
          'macos-screen-recording',
          'control',
          'macos-screen-recording',
          capabilityMetadata(
            false,
            'capability.macos-screen-recording',
            tccReason('Screen Recording', desktop.screenRecording),
            'open-system-settings'
          )
        )
      );
    }
    if (needsAccessibility && desktop.accessibility !== 'granted') {
      targets.push(
        target(
          'resource',
          'macos-accessibility',
          'control',
          'macos-accessibility',
          capabilityMetadata(
            false,
            'capability.macos-accessibility',
            tccReason('Accessibility', desktop.accessibility),
            'open-system-settings'
          )
        )
      );
    }
  }
  if (surface === 'mcp' && facts?.mcp) {
    const connected = facts.mcp.connectionState === 'connected';
    targets.push(
      target(
        'service',
        facts.mcp.serverId,
        'connect',
        facts.mcp.serverId.normalize('NFKC').trim().toLocaleLowerCase('en-US'),
        capabilityMetadata(
          connected,
          'capability.mcp-connection',
          connected ? 'The MCP service is connected.' : 'The MCP service is not connected.',
          connected ? undefined : 'connect-service'
        )
      )
    );
    targets.push(target('tool', facts.mcp.toolName, action === 'read' ? 'read' : 'write'));
  }
  if (facts?.subagent) {
    const capability = subagentPermissionBoundaryAuthority.capability(facts.subagent, surface);
    const liveBoundary = capability?.facts;
    const boundaryAllows = liveBoundary?.active === true;
    const boundary = liveBoundary ?? facts.subagent;
    targets.push(
      target(
        'resource',
        `subagent:${boundary.childRunId}`,
        'execute',
        `subagent:${boundary.childRunId}`,
        {
          ...capabilityMetadata(
            boundaryAllows,
            'capability.subagent-boundary',
            boundaryAllows
              ? 'The child effect is inside the active root boundary.'
              : 'The child effect exceeds or outlives the active root boundary.'
          ),
          rootSessionId: boundary.rootSessionId,
          rootRunId: boundary.rootRunId,
          childSessionId: boundary.childSessionId,
          childRunId: boundary.childRunId,
          ...(capability?.handleId ? { boundaryHandleId: capability.handleId } : {}),
        }
      )
    );
  }
  return targets;
}

export function adaptToolPermissionSurface(
  input: ToolPermissionSurfaceInput
): AdaptedPermissionSurface {
  const surface = surfaceFor(input.toolName, input.riskCategory);
  const action = actionFor(surface, input.toolName, input.riskCategory, input.facts);
  const accessMode: PermissionTarget['access'] =
    action === 'read'
      ? 'read'
      : action === 'execute'
        ? 'execute'
        : action === 'connect'
          ? 'connect'
          : 'write';
  const targets: PermissionTarget[] = [
    target(
      'tool',
      input.toolName,
      accessMode,
      input.toolName.normalize('NFKC').trim().toLowerCase()
    ),
  ];
  const origins: string[] = [];

  if (surface === 'file') {
    for (const value of filePaths(input.toolName, input.input)) {
      targets.push(target('path', value, accessMode, canonicalPath(value, input.workspaceRoot)));
    }
  }

  const record = recordOf(input.input);
  const urlValues = [record.url, record.origin].filter(
    (value): value is string => typeof value === 'string' && Boolean(value.trim())
  );
  if (surface === 'browser' && input.facts?.browser?.currentUrl && urlValues.length === 0) {
    urlValues.push(input.facts.browser.currentUrl);
  }
  for (const value of urlValues) {
    const canonical = canonicalUrl(value);
    if (!canonical) continue;
    targets.push(target('url', value, surface === 'network' ? 'read' : 'control', canonical.url));
    origins.push(canonical.origin);
  }

  const command = surface === 'shell' ? commandFor(input.input) : undefined;
  if (command) {
    targets.push(
      target(
        'command',
        command.display,
        'execute',
        command.redactedDisplay.normalize('NFKC').trim()
      )
    );
    for (const segment of command.segments) {
      for (const argument of segment.argv) {
        const canonical = canonicalUrl(argument);
        if (canonical) origins.push(canonical.origin);
      }
    }
  }

  targets.push(...capabilityTargets(surface, action, input.facts));
  targets.push(...(input.additionalTargets ?? []));
  return {
    surface,
    action,
    targets: uniqueTargets(targets),
    networkOrigins: [...new Set(origins)].sort(),
    ...(command ? { command } : {}),
  };
}

function declaredCapability(request: PermissionRequest): CapabilityResolution | undefined {
  for (const item of request.targets) {
    const metadata = item.metadata;
    if (!metadata || typeof metadata.capabilityAvailable !== 'boolean') continue;
    if (metadata.capabilityAvailable) continue;
    const recoveryAction = metadata.capabilityRecoveryAction;
    return {
      available: false,
      ruleId:
        typeof metadata.capabilityRuleId === 'string'
          ? metadata.capabilityRuleId
          : 'capability.unavailable',
      reason:
        typeof metadata.capabilityReason === 'string'
          ? metadata.capabilityReason
          : 'The required capability is unavailable.',
      ...(recoveryAction === 'open-system-settings' ||
      recoveryAction === 'install-tool' ||
      recoveryAction === 'connect-service'
        ? { recoveryAction }
        : {}),
    };
  }
  return undefined;
}

function liveSubagentCapability(request: PermissionRequest): CapabilityResolution | undefined {
  const ancestry = request.targets.find(
    (item) => item.metadata?.capabilityRuleId === 'capability.subagent-boundary'
  );
  const metadata = ancestry?.metadata;
  if (!metadata || metadata.capabilityAvailable !== true) return undefined;
  const active =
    typeof metadata.boundaryHandleId === 'string' &&
    typeof metadata.rootSessionId === 'string' &&
    typeof metadata.rootRunId === 'string' &&
    typeof metadata.childRunId === 'string' &&
    subagentPermissionBoundaryAuthority.isCapabilityActive({
      handleId: metadata.boundaryHandleId,
      rootSessionId: metadata.rootSessionId,
      rootRunId: metadata.rootRunId,
      childRunId: metadata.childRunId,
      surface: request.surface,
    });
  return active
    ? undefined
    : {
        available: false,
        ruleId: 'capability.subagent-boundary',
        reason: 'The child effect exceeds or outlives the active root boundary.',
      };
}

async function defaultExecutableAvailable(
  executable: string,
  context: { cwd?: string; environment: NodeJS.ProcessEnv },
  platform: NodeJS.Platform
): Promise<boolean> {
  const candidate = executable.trim();
  if (!candidate) return false;
  const executableFile = async (filePath: string): Promise<boolean> => {
    const file = await stat(filePath).catch(() => undefined);
    if (!file?.isFile()) return false;
    if (platform === 'win32') return true;
    return access(filePath, constants.X_OK).then(
      () => true,
      () => false
    );
  };
  const windowsExtensions = (context.environment.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
    .split(';')
    .filter(Boolean);
  const candidateSuffixes = (base: string): string[] => {
    if (platform !== 'win32') return [''];
    const lower = base.toLowerCase();
    return windowsExtensions.some((extension) => lower.endsWith(extension.toLowerCase()))
      ? ['']
      : windowsExtensions;
  };
  const hasPathSeparator =
    candidate.includes('/') || (platform === 'win32' && candidate.includes('\\'));
  if (path.isAbsolute(candidate) || hasPathSeparator) {
    const base = path.isAbsolute(candidate)
      ? candidate
      : path.resolve(context.cwd ?? process.cwd(), candidate);
    for (const suffix of candidateSuffixes(base)) {
      if (await executableFile(`${base}${suffix}`)) return true;
    }
    return false;
  }
  const pathValue = context.environment.PATH ?? '';
  for (const directory of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const extension of candidateSuffixes(candidate)) {
      const resolved = path.join(directory, `${candidate}${extension}`);
      if (await executableFile(resolved)) return true;
    }
  }
  return false;
}

export function createSurfaceCapabilityResolver(
  options: SurfaceCapabilityResolverOptions = {}
): CapabilityResolver {
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  const executableAvailable =
    options.isExecutableAvailable ??
    ((executable, context) => defaultExecutableAvailable(executable, context, platform));
  return async (request) => {
    const liveSubagent = liveSubagentCapability(request);
    if (liveSubagent) return liveSubagent;
    const capability = declaredCapability(request);
    if (capability) return capability;
    if (request.surface === 'shell' && request.command) {
      for (const executable of request.command.executables) {
        if (
          !(await executableAvailable(executable.path || executable.name, {
            cwd: request.command.cwd ?? request.workspaceRoot,
            environment,
          }))
        ) {
          return {
            available: false,
            ruleId: 'capability.executable-missing',
            reason: `Required executable "${executable.name}" is not installed or available on PATH.`,
            recoveryAction: 'install-tool',
          };
        }
      }
    }
    return {
      available: true,
      ruleId: 'capability.available',
      reason: 'Required capability is available.',
    };
  };
}
