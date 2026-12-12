import { execFile, execFileSync, spawnSync } from 'child_process';
import { existsSync, realpathSync } from 'fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'path';

const MAC_BUNDLE_ID = 'com.trycua.driver';
const MAC_TEAM_ID = 'YCK386LBJ7';

export interface CuaDriverRuntime {
  installed: boolean;
  version?: string;
  binaryPath?: string;
  mcpCommand?: string;
  mcpArgs?: string[];
  trusted?: boolean;
  provenance?: 'verified-release' | 'verified-system' | 'managed-state';
  error?: string;
}

export type CuaDriverPermissionState = 'granted' | 'denied' | 'unknown';
export type CuaDriverPermissionUnknownReason =
  'runtime-unavailable' | 'malformed-output' | 'command-failed' | 'timed-out';

export interface CuaDriverPermissionStatus {
  accessibility: CuaDriverPermissionState;
  screenRecording: CuaDriverPermissionState;
  unknownReason?: CuaDriverPermissionUnknownReason;
}

export type CuaDriverPermissionStatusExecutor = (command: string, args: string[]) => string;

export interface CuaDriverHealth {
  status: 'missing' | 'available' | 'connecting' | 'ready' | 'degraded' | 'external' | 'error';
  toolCount: number;
  permissionStatus?: 'ready' | 'required' | 'unknown' | 'not-applicable';
  accessibility?: boolean;
  screenRecording?: boolean;
  message?: string;
}

interface CuaDriverManifestV1 {
  schema_version: '1';
  binary_path: string;
  binary_version: string;
  mcp_invocation: {
    command: string;
    args: string[];
  };
}

export interface CuaDriverProbeOptions {
  candidates: string[];
  execute: (command: string, args: string[]) => string;
  pathExists: (path: string) => boolean;
  canonicalPath?: (path: string) => string;
  trustCandidate?: (
    candidate: string,
    canonicalCandidate: string
  ) => Pick<CuaDriverRuntime, 'trusted' | 'provenance'>;
}

export interface CuaDriverRuntimeDiscoveryOptions {
  managedRoots?: string[];
}

function asManifest(value: unknown): CuaDriverManifestV1 {
  if (!value || typeof value !== 'object') {
    throw new Error('CUA Driver manifest must be an object.');
  }
  const manifest = value as Record<string, unknown>;
  if (manifest.schema_version !== '1') {
    throw new Error(
      `Unsupported CUA Driver manifest schema: ${String(manifest.schema_version ?? 'missing')}`
    );
  }
  const invocation = manifest.mcp_invocation as Record<string, unknown> | undefined;
  if (
    typeof manifest.binary_path !== 'string' ||
    typeof manifest.binary_version !== 'string' ||
    !invocation ||
    typeof invocation.command !== 'string' ||
    !Array.isArray(invocation.args) ||
    invocation.args.some((arg) => typeof arg !== 'string')
  ) {
    throw new Error('CUA Driver manifest is missing its versioned MCP invocation.');
  }
  return manifest as unknown as CuaDriverManifestV1;
}

export function probeCuaDriverRuntime(options: CuaDriverProbeOptions): CuaDriverRuntime {
  let lastError = 'CUA Driver executable was not found.';
  const probedCanonicalCandidates = new Set<string>();

  for (const candidate of [...new Set(options.candidates.filter(Boolean))]) {
    try {
      if (!isAbsolute(candidate)) {
        throw new Error('CUA Driver candidates must use an absolute path.');
      }
      if (!options.pathExists(candidate)) {
        throw new Error('CUA Driver candidate does not exist.');
      }
      const canonicalCandidate = options.canonicalPath?.(candidate) ?? candidate;
      if (probedCanonicalCandidates.has(canonicalCandidate)) continue;
      probedCanonicalCandidates.add(canonicalCandidate);
      // Verify provenance before invoking even the manifest subcommand. A path from
      // persisted state or a well-known app location is not executable merely by existing.
      const trust = options.trustCandidate?.(candidate, canonicalCandidate) ?? {};
      const manifest = asManifest(JSON.parse(options.execute(candidate, ['manifest'])));
      const command = manifest.mcp_invocation.command;
      if (
        !isAbsolute(manifest.binary_path) ||
        !isAbsolute(command) ||
        !options.pathExists(manifest.binary_path) ||
        !options.pathExists(command)
      ) {
        throw new Error('CUA Driver manifest did not provide an existing absolute MCP command.');
      }
      const canonicalBinary = options.canonicalPath?.(manifest.binary_path) ?? manifest.binary_path;
      const canonicalCommand = options.canonicalPath?.(command) ?? command;
      if (canonicalBinary !== canonicalCandidate || canonicalCommand !== canonicalCandidate) {
        throw new Error('CUA Driver manifest must keep the same executable identity.');
      }
      return {
        installed: true,
        version: manifest.binary_version,
        binaryPath: manifest.binary_path,
        mcpCommand: command,
        mcpArgs: [...manifest.mcp_invocation.args],
        ...trust,
      };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  return { installed: false, error: lastError };
}

export function defaultCuaDriverCandidates(
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const candidates: string[] = [];
  if (platform === 'darwin') {
    candidates.push('/Applications/CuaDriver.app/Contents/MacOS/cua-driver');
    if (env.HOME) {
      candidates.push(
        join(env.HOME, 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'),
        join(env.HOME, '.local', 'bin', 'cua-driver')
      );
    }
  }
  return [...new Set(candidates.filter((candidate): candidate is string => Boolean(candidate)))];
}

function isWithinRoot(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}

function verifySignedMacApplication(canonicalCandidate: string): void {
  const appBundle = dirname(dirname(dirname(canonicalCandidate)));
  if (
    basename(canonicalCandidate) !== 'cua-driver' ||
    basename(dirname(canonicalCandidate)) !== 'MacOS' ||
    basename(dirname(dirname(canonicalCandidate))) !== 'Contents' ||
    basename(appBundle) !== 'CuaDriver.app'
  ) {
    throw new Error('CUA Driver has an unexpected macOS application identity.');
  }
  const verify = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appBundle], {
    encoding: 'utf8',
  });
  const metadata = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', appBundle], {
    encoding: 'utf8',
  });
  const gatekeeper = spawnSync(
    '/usr/sbin/spctl',
    ['--assess', '--type', 'execute', '--verbose=4', appBundle],
    { encoding: 'utf8' }
  );
  const signingText = `${metadata.stdout ?? ''}\n${metadata.stderr ?? ''}`;
  if (
    verify.status !== 0 ||
    metadata.status !== 0 ||
    gatekeeper.status !== 0 ||
    !signingText.includes(`Identifier=${MAC_BUNDLE_ID}`) ||
    !signingText.includes(`TeamIdentifier=${MAC_TEAM_ID}`)
  ) {
    throw new Error('CUA Driver failed macOS signing or Gatekeeper verification.');
  }
}

function verifiedMacSystemRuntime(
  canonicalCandidate: string,
  env: NodeJS.ProcessEnv = process.env
): Pick<CuaDriverRuntime, 'trusted' | 'provenance'> {
  const allowed = ['/Applications/CuaDriver.app/Contents/MacOS/cua-driver'];
  if (env.HOME) {
    allowed.push(
      join(env.HOME, 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver')
    );
  }
  const canonicalAllowed = allowed.filter(existsSync).map((candidate) => realpathSync(candidate));
  if (!canonicalAllowed.includes(canonicalCandidate)) {
    throw new Error('CUA Driver is outside a trusted macOS application bundle.');
  }
  verifySignedMacApplication(canonicalCandidate);
  return { trusted: true, provenance: 'verified-system' };
}

function verifiedMacManagedRuntime(
  canonicalCandidate: string,
  managedRoots: string[]
): Pick<CuaDriverRuntime, 'trusted' | 'provenance'> {
  if (!managedRoots.some((root) => isWithinRoot(root, canonicalCandidate))) {
    throw new Error('CUA Driver is outside the configured managed runtime roots.');
  }
  verifySignedMacApplication(canonicalCandidate);
  return { trusted: true, provenance: 'managed-state' };
}

export function getCuaDriverRuntime(
  additionalCandidates: string[] = [],
  options: CuaDriverRuntimeDiscoveryOptions = {}
): CuaDriverRuntime {
  const managedRoots = (options.managedRoots ?? [])
    .filter((root) => isAbsolute(root) && existsSync(root))
    .map((root) => realpathSync(root));
  return probeCuaDriverRuntime({
    candidates: [...additionalCandidates, ...defaultCuaDriverCandidates()],
    execute: (command, args) =>
      execFileSync(command, args, {
        encoding: 'utf-8',
        timeout: 5_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim(),
    pathExists: existsSync,
    canonicalPath: realpathSync,
    trustCandidate: (_candidate, canonicalCandidate) => {
      if (process.platform === 'darwin') {
        if (managedRoots.some((root) => isWithinRoot(root, canonicalCandidate))) {
          return verifiedMacManagedRuntime(canonicalCandidate, managedRoots);
        }
        return verifiedMacSystemRuntime(canonicalCandidate);
      }
      if (managedRoots.some((root) => isWithinRoot(root, canonicalCandidate))) {
        return { trusted: true, provenance: 'managed-state' };
      }
      throw new Error('CUA Driver state path is outside the trusted managed runtime roots.');
    },
  });
}

export function getCuaDriverPermissionStatus(
  runtime: CuaDriverRuntime,
  execute: CuaDriverPermissionStatusExecutor = (command, args) =>
    execFileSync(command, args, {
      encoding: 'utf-8',
      timeout: 5_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
): CuaDriverPermissionStatus {
  const unknown = (unknownReason: CuaDriverPermissionUnknownReason): CuaDriverPermissionStatus => ({
    accessibility: 'unknown',
    screenRecording: 'unknown',
    unknownReason,
  });
  if (!runtime.installed || !runtime.mcpCommand) return unknown('runtime-unavailable');
  let output: string;
  try {
    output = execute(runtime.mcpCommand, ['permissions', 'status', '--json']).trim();
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    return unknown(
      code === 'ETIMEDOUT' || /timed?\s*out/i.test(String(error)) ? 'timed-out' : 'command-failed'
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output) as unknown;
  } catch {
    return unknown('malformed-output');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return unknown('malformed-output');
  }
  const value = parsed as Record<string, unknown>;
  if (typeof value.accessibility !== 'boolean' || typeof value.screen_recording !== 'boolean') {
    return unknown('malformed-output');
  }
  return {
    accessibility: value.accessibility ? 'granted' : 'denied',
    screenRecording: value.screen_recording ? 'granted' : 'denied',
  };
}

export type CuaDriverPermissionGrantExecutor = (command: string, args: string[]) => Promise<void>;

function executePermissionGrant(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
      (error) => {
        if (error) reject(error);
        else resolve();
      }
    );
  });
}

/**
 * Starts CUA Driver's own permission onboarding flow after an explicit user action.
 * The command and argv come exclusively from the already-verified runtime manifest;
 * renderer input can never supply an executable, argument, URL, or shell fragment.
 */
export async function requestCuaDriverPermissions(
  runtime: CuaDriverRuntime,
  execute: CuaDriverPermissionGrantExecutor = executePermissionGrant
): Promise<void> {
  if (!runtime.installed || !runtime.mcpCommand) {
    throw new Error(runtime.error || 'CUA Driver is not installed.');
  }
  if (!isAbsolute(runtime.mcpCommand)) {
    throw new Error('CUA Driver manifest did not provide an absolute permission command.');
  }
  await execute(runtime.mcpCommand, ['permissions', 'grant']);
}

export function buildCuaDriverHealth(input: {
  runtime: Pick<CuaDriverRuntime, 'installed' | 'version' | 'error'>;
  enabled: boolean;
  platform?: string;
  connection?: { status: string; toolCount: number; error?: string };
  externalConnection?: { status: string; toolCount: number; error?: string };
  permissions?: CuaDriverPermissionStatus | { accessibility: boolean; screenRecording: boolean };
}): CuaDriverHealth {
  const { runtime, enabled, connection, externalConnection, permissions } = input;
  if (!runtime.installed) {
    return { status: 'missing', toolCount: 0, message: runtime.error };
  }

  const accessibility =
    typeof permissions?.accessibility === 'boolean'
      ? permissions.accessibility
      : permissions?.accessibility === 'granted'
        ? true
        : permissions?.accessibility === 'denied'
          ? false
          : undefined;
  const screenRecording =
    typeof permissions?.screenRecording === 'boolean'
      ? permissions.screenRecording
      : permissions?.screenRecording === 'granted'
        ? true
        : permissions?.screenRecording === 'denied'
          ? false
          : undefined;
  const permissionStatus: NonNullable<CuaDriverHealth['permissionStatus']> = permissions
    ? accessibility === undefined || screenRecording === undefined
      ? 'unknown'
      : accessibility && screenRecording
        ? 'ready'
        : 'required'
    : (input.platform ?? process.platform) === 'darwin'
      ? 'unknown'
      : 'not-applicable';
  const permissionFields = {
    permissionStatus,
    ...(accessibility !== undefined || screenRecording !== undefined
      ? {
          ...(accessibility !== undefined ? { accessibility } : {}),
          ...(screenRecording !== undefined ? { screenRecording } : {}),
        }
      : {}),
  };

  if (!enabled) {
    return { status: 'available', toolCount: 0, ...permissionFields };
  }
  if (!connection && externalConnection?.status === 'connected') {
    return {
      status: 'external',
      toolCount: externalConnection.toolCount,
      ...permissionFields,
    };
  }
  if (!connection || connection.status === 'connecting' || connection.status === 'disconnected') {
    return { status: 'connecting', toolCount: connection?.toolCount ?? 0, ...permissionFields };
  }
  if (connection.status === 'error') {
    return { status: 'error', toolCount: 0, ...permissionFields, message: connection.error };
  }

  if (
    connection.toolCount === 0 ||
    permissionStatus === 'required' ||
    permissionStatus === 'unknown'
  ) {
    return {
      status: 'degraded',
      toolCount: connection.toolCount,
      ...permissionFields,
      message:
        permissionStatus === 'required'
          ? 'CUA Driver needs Accessibility and Screen Recording permissions.'
          : permissionStatus === 'unknown'
            ? 'CUA Driver permission status could not be read; diagnose permission setup.'
            : 'CUA Driver connected without a discovered tool catalog.',
    };
  }
  return { status: 'ready', toolCount: connection.toolCount, ...permissionFields };
}

export function buildCuaDriverMcpConfig(
  runtime: CuaDriverRuntime,
  hostBundleId: string
): { type: 'stdio'; command: string; args: string[] } {
  if (!runtime.installed || !runtime.mcpCommand) {
    throw new Error(runtime.error || 'CUA Driver is not installed.');
  }
  const args = [...(runtime.mcpArgs ?? ['mcp'])];
  if (!args.includes('--host-bundle-id')) {
    args.push('--host-bundle-id', hostBundleId);
  }
  return { type: 'stdio', command: runtime.mcpCommand, args };
}
