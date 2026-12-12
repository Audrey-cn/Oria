/**
 * Built-in plugin state management.
 *
 * Manages the enable/disable state of core tool groups and the install lifecycle
 * of app-bundled plugin and Skill packages.
 *
 * State is persisted in a standalone JSON file to avoid coupling with the main
 * plugin registry, and to allow synchronous reads from the tool-builder without
 * importing the full plugin service (which would create import cycles).
 */

import { app } from 'electron';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { randomUUID } from 'crypto';
import { basename, dirname, join } from 'path';
import { isDeepStrictEqual } from 'util';
import { BRAND } from '../../shared/brand';
import {
  beginCuaDriverManagedRemoval,
  installCuaDriverRuntime,
  isCuaDriverManagedRuntime,
} from '../computer-use/cua-driver-installer';
import {
  CUA_DRIVER_TRUSTED_RELEASES,
  type CuaDriverReleaseChannel,
} from '../computer-use/cua-driver-release';
import {
  buildCuaDriverHealth,
  buildCuaDriverMcpConfig,
  getCuaDriverRuntime,
  probeCuaDriverRuntime,
  type CuaDriverRuntime,
} from '../computer-use/cua-driver-runtime';
import {
  assertValidMcpServerConfig,
  getMcpSettingsPath,
  mutateMcpSettingsFile,
  readMcpSettingsFile,
} from '../mcp/settings-store';
import type { McpSettingsFile } from '../mcp/types';
import type { McpServerConfig } from '../mcp/types';
import { configureTrustedCuaRuntimeOwnership } from '../mcp/service';
import { mcpStaticCredentialStore } from '../mcp/static-credential-store';

export { buildCuaDriverHealth, buildCuaDriverMcpConfig, probeCuaDriverRuntime };

// ── Types ────────────────────────────────────────────────────────────────────

export type BuiltinToolGroup = 'browser';

export type BuiltinPluginKind = 'tool-group' | 'skills-package' | 'local-bundle' | 'external-mcp';

export interface BuiltinPluginDefinition {
  id: string;
  name: string;
  description: string;
  kind: BuiltinPluginKind;
  toolGroup?: BuiltinToolGroup;
  repository?: string;
  homepage?: string;
  icon?: string;
  cachedSourcePath?: string;
}

export interface BuiltinPluginState {
  enabled: boolean;
  updatedAt?: string;
  lastCommit?: string;
  installed?: boolean;
  binaryPath?: string;
  installationSource?: BuiltinInstallationSource;
  mcpOwnership?: BuiltinMcpOwnership;
  updateAvailable?: boolean;
}

export interface BuiltinMcpOwnership {
  active: boolean;
  managedCuaDriver: McpServerConfig;
  hadPreviousCuaDriver: boolean;
  previousCuaDriver?: McpServerConfig;
  hadPreviousComputerUse: boolean;
  previousComputerUse?: McpServerConfig;
}

export type BuiltinInstallationSource =
  'builtin' | 'bundled' | 'verified-release' | 'system' | 'git';

export interface BuiltinPluginInfo {
  id: string;
  name: string;
  description: string;
  kind: BuiltinPluginKind;
  enabled: boolean;
  status: 'available' | 'not-installed';
  installed: boolean;
  installable: boolean;
  canUninstall: boolean;
  installationSource: BuiltinInstallationSource;
  version?: string;
  repository?: string;
  homepage?: string;
  canUpdate: boolean;
  approvedVersion?: string;
  releaseChannel?: CuaDriverReleaseChannel;
  updateAvailable?: boolean;
  canRepair?: boolean;
  canRepairIntegration?: boolean;
  canInstallManaged?: boolean;
  updatePolicy?: 'application';
  path?: string;
  skills?: Array<{ name: string; description: string; directory: string }>;
  runtimeHealth?: import('../computer-use/cua-driver-runtime').CuaDriverHealth;
}

// ── Definitions ──────────────────────────────────────────────────────────────

export const BUILTIN_DEFINITIONS: BuiltinPluginDefinition[] = [
  {
    id: 'cua-driver',
    name: 'CUA Driver',
    description:
      '第三方 Computer Use 运行时，通过 MCP 提供桌面控制、无障碍、窗口管理和轨迹录制；工具目录按实时连接动态发现。',
    kind: 'external-mcp',
    repository: 'https://github.com/trycua/cua',
    homepage: 'https://github.com/trycua/cua',
    icon: 'monitor-smartphone',
  },
  {
    id: 'playwright-browser',
    name: 'Playwright Browser',
    description:
      'Automated browser interactions — navigation, screenshots, DOM inspection, form fills, and testing. Powered by browser_* tools.',
    kind: 'tool-group',
    toolGroup: 'browser',
    icon: 'globe',
  },
  {
    id: 'superpowers',
    name: 'Superpowers',
    description:
      'A bundled agent workflow framework with 14 core skills: brainstorming, parallel agents, TDD, systematic debugging, and more.',
    kind: 'skills-package',
    cachedSourcePath: 'superpowers',
    repository: 'https://github.com/obra/superpowers',
    homepage: 'https://github.com/obra/superpowers',
    icon: 'zap',
  },
  {
    id: 'visualize',
    name: 'Visualize',
    description:
      'Interactive charts, maps, diagrams, simulations, 3D models, and data explorers rendered directly in conversation.',
    kind: 'local-bundle',
    cachedSourcePath: 'visualize',
    homepage: 'https://openai.com/',
    icon: 'bar-chart-3',
  },
  {
    id: 'chrome',
    name: 'Chrome',
    description:
      "Control the user's existing Chrome browser — reuse logged-in sessions, cookies, extensions, and tabs.",
    kind: 'local-bundle',
    cachedSourcePath: 'chrome',
    homepage: 'https://github.com/openai/openai/tree/master/lib/browser_use/plugin',
    icon: 'chrome',
  },
  {
    id: 'browser',
    name: 'Browser',
    description:
      'In-app browser control for local development pages — navigate, inspect, click, type, and screenshot localhost and file:// targets.',
    kind: 'local-bundle',
    cachedSourcePath: 'browser',
    homepage: 'https://github.com/openai/openai/tree/master/lib/browser_use/plugin',
    icon: 'monitor',
  },
  {
    id: 'excalidraw',
    name: 'Excalidraw',
    description:
      'Hand-drawn style diagrams — architecture, flowcharts, sequence diagrams, and whiteboards as interactive Excalidraw JSON.',
    kind: 'local-bundle',
    cachedSourcePath: 'excalidraw',
    icon: 'pen-tool',
  },
  {
    id: 'github-code-review',
    name: 'GitHub Code Review',
    description:
      'Structured PR review workflows — diff analysis, inline comments via gh CLI, multi-dimensional parallel review with confidence filtering.',
    kind: 'local-bundle',
    cachedSourcePath: 'github-code-review',
    icon: 'git-pull-request',
  },
  {
    id: 'skills-collection',
    name: 'Skills Collection',
    description: '内置专业技能集合，覆盖代码审查、架构设计、安全分析、MCP 开发和插件开发等工作流。',
    kind: 'local-bundle',
    cachedSourcePath: 'skills-collection',
    icon: 'layers',
  },
];

// ── State file ───────────────────────────────────────────────────────────────

function stateFilePath(): string {
  return join(app.getPath('userData'), 'builtin-plugins.json');
}

export class BuiltinPluginStateReadError extends Error {
  constructor(
    readonly filePath: string,
    detail: string
  ) {
    super(`Failed to read built-in plugin state at "${filePath}": ${detail}`);
    this.name = 'BuiltinPluginStateReadError';
  }
}

export const CUA_DRIVER_MANAGED_CLEANUP_ERROR_CODE = 'cua_driver_managed_cleanup_failed' as const;
export const CUA_DRIVER_MANAGED_CLEANUP_ERROR_MESSAGE =
  "CUA Driver integration was removed, but Oria could not delete its quarantined managed runtime. Remove any folder named cua-driver.remove-* from Oria's managed runtimes directory before reinstalling.";

export class CuaDriverManagedCleanupError extends Error {
  readonly code = CUA_DRIVER_MANAGED_CLEANUP_ERROR_CODE;

  constructor() {
    super(CUA_DRIVER_MANAGED_CLEANUP_ERROR_MESSAGE);
    this.name = 'CuaDriverManagedCleanupError';
  }
}

const CUA_DRIVER_MANAGED_INSTALL_PHASES = [
  'resolving-release',
  'downloading',
  'verifying',
  'installing',
] as const;

const CUA_DRIVER_MANAGED_INSTALL_CODES = [
  'invalid-install-root',
  'invalid-version',
  'unsafe-install-path',
  'install-busy',
  'rate-limited',
  'download-failed',
  'untrusted-redirect',
  'size-mismatch',
  'invalid-response',
  'checksum-mismatch',
  'invalid-manifest',
  'unsafe-archive',
  'signature-invalid',
  'version-mismatch',
  'unsupported-platform',
  'invalid-archive',
  'runtime-probe-failed',
  'write-denied',
  'install-failed',
  'rollback-failed',
] as const;

type CuaDriverManagedInstallPhase = (typeof CUA_DRIVER_MANAGED_INSTALL_PHASES)[number];
type CuaDriverManagedInstallCode = (typeof CUA_DRIVER_MANAGED_INSTALL_CODES)[number];

export class CuaDriverManagedInstallError extends Error {
  constructor(
    readonly phase: CuaDriverManagedInstallPhase,
    readonly code: CuaDriverManagedInstallCode
  ) {
    super('CUA Driver managed install failed.');
    this.name = 'CuaDriverManagedInstallError';
  }
}

export function isCuaDriverManagedInstallTelemetry(
  phase: unknown,
  code: unknown
): phase is CuaDriverManagedInstallPhase {
  return (
    typeof phase === 'string' &&
    typeof code === 'string' &&
    (CUA_DRIVER_MANAGED_INSTALL_PHASES as readonly string[]).includes(phase) &&
    (CUA_DRIVER_MANAGED_INSTALL_CODES as readonly string[]).includes(code)
  );
}

export function formatCuaDriverManagedInstallError(
  phase: CuaDriverManagedInstallPhase,
  code: CuaDriverManagedInstallCode
): string {
  return `CUA Driver managed install failed (phase: ${phase}; code: ${code}).`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateBuiltinState(value: unknown): asserts value is Record<string, BuiltinPluginState> {
  if (!isRecord(value)) throw new Error('Expected a JSON object.');
  for (const [id, rawState] of Object.entries(value)) {
    if (!isRecord(rawState) || typeof rawState.enabled !== 'boolean') {
      throw new Error(`Built-in plugin "${id}" has an invalid state object.`);
    }
    if (rawState.installed !== undefined && typeof rawState.installed !== 'boolean') {
      throw new Error(`Built-in plugin "${id}" has an invalid installed flag.`);
    }
    if (rawState.binaryPath !== undefined && typeof rawState.binaryPath !== 'string') {
      throw new Error(`Built-in plugin "${id}" has an invalid binary path.`);
    }
    if (rawState.updateAvailable !== undefined && typeof rawState.updateAvailable !== 'boolean') {
      throw new Error(`Built-in plugin "${id}" has an invalid update flag.`);
    }
    if (rawState.mcpOwnership !== undefined) {
      const ownership = rawState.mcpOwnership;
      if (
        !isRecord(ownership) ||
        typeof ownership.active !== 'boolean' ||
        !isRecord(ownership.managedCuaDriver) ||
        typeof ownership.hadPreviousCuaDriver !== 'boolean' ||
        typeof ownership.hadPreviousComputerUse !== 'boolean'
      ) {
        throw new Error(`Built-in plugin "${id}" has invalid MCP ownership metadata.`);
      }
      assertValidMcpServerConfig(
        `built-in plugin "${id}" managed CUA Driver`,
        ownership.managedCuaDriver
      );
      const previousCuaDriverPresent = ownership.previousCuaDriver !== undefined;
      if (ownership.hadPreviousCuaDriver !== previousCuaDriverPresent) {
        throw new Error(
          `Built-in plugin "${id}" has inconsistent previous CUA Driver ownership metadata.`
        );
      }
      if (previousCuaDriverPresent) {
        assertValidMcpServerConfig(
          `built-in plugin "${id}" previous CUA Driver`,
          ownership.previousCuaDriver
        );
      }
      const previousComputerUsePresent = ownership.previousComputerUse !== undefined;
      if (ownership.hadPreviousComputerUse !== previousComputerUsePresent) {
        throw new Error(
          `Built-in plugin "${id}" has inconsistent previous Computer Use ownership metadata.`
        );
      }
      if (previousComputerUsePresent) {
        assertValidMcpServerConfig(
          `built-in plugin "${id}" previous Computer Use`,
          ownership.previousComputerUse
        );
      }
    }
  }
}

function readStateFile(): Record<string, BuiltinPluginState> {
  const filePath = stateFilePath();
  if (!existsSync(filePath)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'));
    validateBuiltinState(parsed);
    return parsed;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new BuiltinPluginStateReadError(filePath, detail);
  }
}

function refreshTrustedCuaRuntimeOwnership(): void {
  try {
    configureTrustedCuaRuntimeOwnership(getActiveCuaMcpRuntimeOwnership());
  } catch {
    configureTrustedCuaRuntimeOwnership(undefined);
  }
}

function writeStateFile(states: Record<string, BuiltinPluginState>): void {
  const filePath = stateFilePath();
  const directory = dirname(filePath);
  mkdirSync(directory, { recursive: true });
  const temporaryPath = join(
    directory,
    `.${basename(filePath)}.${process.pid}.${randomUUID()}.tmp`
  );
  try {
    writeFileSync(temporaryPath, JSON.stringify(states, null, 2), {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    renameSync(temporaryPath, filePath);
    chmodSync(filePath, 0o600);
  } catch (error) {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    throw error;
  }
  refreshTrustedCuaRuntimeOwnership();
}

function cuaDriverInstallRoot(): string {
  return join(app.getPath('userData'), 'runtimes', 'cua-driver');
}

export function configuredCuaDriverRuntime(
  states: Record<string, BuiltinPluginState> = readStateFile()
): CuaDriverRuntime {
  const state = states['cua-driver'];
  const binaryPath = state?.binaryPath;
  const runtime = getCuaDriverRuntime(binaryPath ? [binaryPath] : [], {
    managedRoots: [join(cuaDriverInstallRoot(), 'releases')],
  });
  if (state?.installationSource === 'verified-release' && binaryPath) {
    if (
      !runtime.installed ||
      runtime.binaryPath !== binaryPath ||
      !isCuaDriverManagedRuntime(runtime, cuaDriverInstallRoot())
    ) {
      return {
        installed: false,
        error: 'The configured Oria-managed CUA Driver runtime is unavailable or untrusted.',
      };
    }
  }
  return runtime;
}

// ── Synchronous accessors (for tool-builder, no async) ───────────────────────

/**
 * Check if a built-in tool group is currently enabled.
 * Used by tool-builder.ts to gate browser/computer-use tool creation.
 * Defaults to true (enabled) if no state file exists yet.
 */
export function isBuiltinToolGroupEnabled(group: BuiltinToolGroup): boolean {
  const states = readStateFile();
  const def = BUILTIN_DEFINITIONS.find((d) => d.toolGroup === group);
  if (!def) return true;
  const state = states[def.id];
  return state?.enabled !== false;
}

/**
 * Check if CUA Driver is installed and enabled
 */
export function isCuaDriverEnabled(): boolean {
  const states = readStateFile();
  const state = states['cua-driver'];
  return state?.enabled === true && configuredCuaDriverRuntime(states).installed;
}

/**
 * Returns the exact user-settings source that is currently confirmed by the
 * built-in ownership ledger and settings file. The MCP host uses this narrow
 * seam to grant trusted CUA runtime semantics; names alone are never enough.
 */
export function getActiveCuaMcpRuntimeOwnership():
  { sourceId: 'cua-driver'; config: McpServerConfig } | undefined {
  const states = readStateFile();
  const state = states['cua-driver'];
  const ownership = state?.mcpOwnership;
  if (!state?.enabled || !ownership?.active) return undefined;
  const configured = readMcpSettingsFile(getMcpSettingsPath()).mcpServers['cua-driver'];
  if (!isDeepStrictEqual(configured, ownership.managedCuaDriver)) return undefined;
  return { sourceId: 'cua-driver', config: cloneMcpConfig(ownership.managedCuaDriver)! };
}

// ── Install paths ────────────────────────────────────────────────────────────

interface BundledPluginsRootOptions {
  isPackaged: boolean;
  appPath: string;
  resourcesPath: string;
}

export function resolveBundledPluginsRoot({
  isPackaged,
  appPath,
  resourcesPath,
}: BundledPluginsRootOptions): string {
  if (isPackaged) return join(resourcesPath, 'plugins', 'builtin');

  // electron-vite starts the development app from out/main/index.mjs, so
  // Electron may report out/main rather than the repository root as appPath.
  // Walk only a few ancestors and keep the original location as the stable
  // fallback used by tests and non-standard development launchers.
  const fallback = join(appPath, 'resources', 'plugins', 'builtin');
  let directory = appPath;
  for (let depth = 0; depth < 4; depth += 1) {
    const candidate = join(directory, 'resources', 'plugins', 'builtin');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return fallback;
}

function bundledPluginsRoot(): string {
  return resolveBundledPluginsRoot({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
  });
}

function hasBundleFile(path: string): boolean {
  const file = lstatSync(path, { throwIfNoEntry: false });
  return !!file?.isFile() && file.size > 0;
}

function hasBundlePayload(bundle: string, name: string): boolean {
  if (
    (name === 'browser' || name === 'chrome') &&
    !hasBundleFile(join(bundle, 'scripts', 'browser-client.mjs'))
  ) {
    return false;
  }
  const skills = join(bundle, 'skills');
  return (
    hasBundleFile(join(skills, 'SKILL.md')) ||
    readdirSync(skills, { withFileTypes: true }).some(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        entry.name !== 'node_modules' &&
        hasBundleFile(join(skills, entry.name, 'SKILL.md'))
    )
  );
}

export function findVersionedPluginBundle(
  pluginsRoot: string,
  cachedSourcePath: string
): string | null {
  const root = join(pluginsRoot, cachedSourcePath);
  if (!existsSync(root)) return null;

  try {
    const entries = readdirSync(root, { withFileTypes: true })
      .filter((e: { isDirectory: () => boolean }) => e.isDirectory())
      .map((e: { name: string }) => e.name)
      .filter((n: string) => /^\d+(?:\.\d+)*$/.test(n))
      .sort((left: string, right: string) =>
        right.localeCompare(left, undefined, { numeric: true })
      );
    for (const version of entries) {
      const bundle = join(root, version);
      const manifest = join(bundle, '.codex-plugin', 'plugin.json');
      // Excluded bundles can leave empty directory trees. Only those may be skipped:
      // a damaged upgrade must not silently reactivate an older package.
      if (!hasBundleFile(manifest)) {
        const contents = readdirSync(bundle, { recursive: true, withFileTypes: true });
        if (contents.every((entry) => entry.isDirectory())) continue;
        return null;
      }
      const raw: unknown = JSON.parse(readFileSync(manifest, 'utf-8'));
      const name = basename(root);
      if (
        !isRecord(raw) ||
        raw.name !== name ||
        raw.version !== version ||
        typeof raw.skills !== 'string' ||
        !/^(?:\.\/)?skills\/?$/.test(raw.skills)
      ) {
        return null;
      }
      return hasBundlePayload(bundle, name) ? bundle : null;
    }
  } catch {
    // A broken or unreadable package is unavailable.
  }
  return null;
}

function findBundledPlugin(cachedSourcePath: string): string | null {
  return findVersionedPluginBundle(bundledPluginsRoot(), cachedSourcePath);
}

function compareReleaseVersions(
  left: string | undefined,
  right: string | undefined
): number | null {
  const parse = (value: string | undefined) =>
    value
      ?.match(/^(\d+)\.(\d+)\.(\d+)$/)
      ?.slice(1)
      .map(Number) ?? null;
  const leftParts = parse(left);
  const rightParts = parse(right);
  if (!leftParts || !rightParts) return null;
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
  }
  return 0;
}

function approvedCuaDriverRelease() {
  return [...CUA_DRIVER_TRUSTED_RELEASES].sort(
    (left, right) => compareReleaseVersions(right.version, left.version) ?? 0
  )[0];
}

// ── MCP sync ─────────────────────────────────────────────────────────────────

type OwnershipConfigField = 'managedCuaDriver' | 'previousCuaDriver' | 'previousComputerUse';

function ownershipConfigKey(pluginId: string, field: OwnershipConfigField): string {
  return `${pluginId}\0${field}`;
}

function collectOwnershipConfigs(
  states: Record<string, BuiltinPluginState>
): Record<string, McpServerConfig> {
  const configs: Record<string, McpServerConfig> = {};
  for (const [pluginId, state] of Object.entries(states)) {
    const ownership = state.mcpOwnership;
    if (!ownership) continue;
    configs[ownershipConfigKey(pluginId, 'managedCuaDriver')] = ownership.managedCuaDriver;
    if (ownership.previousCuaDriver) {
      configs[ownershipConfigKey(pluginId, 'previousCuaDriver')] = ownership.previousCuaDriver;
    }
    if (ownership.previousComputerUse) {
      configs[ownershipConfigKey(pluginId, 'previousComputerUse')] = ownership.previousComputerUse;
    }
  }
  return configs;
}

function applyOwnershipConfigs(
  states: Record<string, BuiltinPluginState>,
  configs: Record<string, McpServerConfig>
): Record<string, BuiltinPluginState> {
  const nextStates = structuredClone(states);
  for (const [pluginId, state] of Object.entries(nextStates)) {
    const ownership = state.mcpOwnership;
    if (!ownership) continue;
    ownership.managedCuaDriver = structuredClone(
      configs[ownershipConfigKey(pluginId, 'managedCuaDriver')]
    );
    const previousCuaDriver = configs[ownershipConfigKey(pluginId, 'previousCuaDriver')];
    if (previousCuaDriver) ownership.previousCuaDriver = structuredClone(previousCuaDriver);
    const previousComputerUse = configs[ownershipConfigKey(pluginId, 'previousComputerUse')];
    if (previousComputerUse) ownership.previousComputerUse = structuredClone(previousComputerUse);
  }
  return nextStates;
}

export async function migrateBuiltinMcpOwnershipCredentials(): Promise<void> {
  let states = readStateFile();
  const configs = collectOwnershipConfigs(states);
  if (Object.keys(configs).length === 0) return;
  await mcpStaticCredentialStore.migrateConfigMap(configs, async (nextConfigs) => {
    states = applyOwnershipConfigs(states, nextConfigs);
    writeStateFile(states);
  });
}

export function listBuiltinMcpCredentialRefs(): Set<string> {
  const refs = new Set<string>();
  for (const config of Object.values(collectOwnershipConfigs(readStateFile()))) {
    if (config.credentials?.credentialRef) refs.add(config.credentials.credentialRef);
  }
  return refs;
}

function cloneMcpConfig(config: McpServerConfig | undefined): McpServerConfig | undefined {
  return config ? (JSON.parse(JSON.stringify(config)) as McpServerConfig) : undefined;
}

function mcpEntryMatches(
  actual: McpServerConfig | undefined,
  expectedPresent: boolean,
  expected: McpServerConfig | undefined
): boolean {
  return expectedPresent ? isDeepStrictEqual(actual, expected) : actual === undefined;
}

function activateCuaMcpConfig(
  existingOwnership: BuiltinMcpOwnership | undefined,
  allowTakeover: boolean,
  runtime: CuaDriverRuntime = configuredCuaDriverRuntime()
): BuiltinMcpOwnership {
  const mcpSettingsPath = getMcpSettingsPath();
  const managedCuaDriver = buildCuaDriverMcpConfig(runtime, BRAND.appId);
  let nextOwnership: BuiltinMcpOwnership | undefined;
  mutateMcpSettingsFile(mcpSettingsPath, (settings) => {
    const currentCuaDriver = settings.mcpServers['cua-driver'];
    const currentComputerUse = settings.mcpServers['computer-use'];
    if (existingOwnership?.active) {
      if (
        !isDeepStrictEqual(currentCuaDriver, existingOwnership.managedCuaDriver) ||
        currentComputerUse !== undefined
      ) {
        throw new Error('CUA Driver MCP ownership conflict: the user changed an Oria-managed key.');
      }
      nextOwnership = {
        ...existingOwnership,
        active: true,
        managedCuaDriver: cloneMcpConfig(managedCuaDriver)!,
      };
    } else if (existingOwnership) {
      if (
        !mcpEntryMatches(
          currentCuaDriver,
          existingOwnership.hadPreviousCuaDriver,
          existingOwnership.previousCuaDriver
        ) ||
        !mcpEntryMatches(
          currentComputerUse,
          existingOwnership.hadPreviousComputerUse,
          existingOwnership.previousComputerUse
        )
      ) {
        throw new Error(
          'CUA Driver MCP ownership conflict: restored user keys changed while disabled.'
        );
      }
      nextOwnership = {
        ...existingOwnership,
        active: true,
        managedCuaDriver: cloneMcpConfig(managedCuaDriver)!,
      };
    } else {
      if (!allowTakeover && (currentCuaDriver !== undefined || currentComputerUse !== undefined)) {
        throw new Error(
          'CUA Driver MCP ownership conflict: existing user-owned keys require an explicit managed install.'
        );
      }
      nextOwnership = {
        active: true,
        managedCuaDriver: cloneMcpConfig(managedCuaDriver)!,
        hadPreviousCuaDriver: currentCuaDriver !== undefined,
        previousCuaDriver: cloneMcpConfig(currentCuaDriver),
        hadPreviousComputerUse: currentComputerUse !== undefined,
        previousComputerUse: cloneMcpConfig(currentComputerUse),
      };
    }
    settings.mcpServers['cua-driver'] = managedCuaDriver;
    delete settings.mcpServers['computer-use'];
  });
  return nextOwnership!;
}

function deactivateCuaMcpConfig(
  existingOwnership: BuiltinMcpOwnership | undefined
): BuiltinMcpOwnership | undefined {
  if (!existingOwnership?.active) return existingOwnership;
  mutateMcpSettingsFile(getMcpSettingsPath(), (settings) => {
    if (isDeepStrictEqual(settings.mcpServers['cua-driver'], existingOwnership.managedCuaDriver)) {
      restoreMcpServerEntry(
        settings,
        'cua-driver',
        existingOwnership.hadPreviousCuaDriver ? existingOwnership.previousCuaDriver : undefined
      );
    }
    // Oria owns the absence of the migrated key only while it remains absent.
    // A value added by the user during activation is never overwritten.
    if (settings.mcpServers['computer-use'] === undefined) {
      restoreMcpServerEntry(
        settings,
        'computer-use',
        existingOwnership.hadPreviousComputerUse ? existingOwnership.previousComputerUse : undefined
      );
    }
  });
  return { ...existingOwnership, active: false };
}

function retargetInactiveCuaMcpOwnership(
  existingOwnership: BuiltinMcpOwnership | undefined,
  runtime: CuaDriverRuntime
): BuiltinMcpOwnership | undefined {
  if (!existingOwnership) return undefined;
  return {
    ...existingOwnership,
    active: false,
    managedCuaDriver: buildCuaDriverMcpConfig(runtime, BRAND.appId),
  };
}

function syncMcpConfigForPlugin(
  pluginId: string,
  enabled: boolean,
  state: BuiltinPluginState,
  allowTakeover = false
): BuiltinMcpOwnership | undefined {
  if (pluginId !== 'cua-driver') return state.mcpOwnership;
  return enabled
    ? activateCuaMcpConfig(state.mcpOwnership, allowTakeover)
    : deactivateCuaMcpConfig(state.mcpOwnership);
}

function restoreMcpServerEntry(
  settings: McpSettingsFile,
  serverName: string,
  previous: McpSettingsFile['mcpServers'][string] | undefined
): void {
  if (previous) settings.mcpServers[serverName] = previous;
  else delete settings.mcpServers[serverName];
}

function adoptExactLegacyCuaMcpOwnership(states: Record<string, BuiltinPluginState>): boolean {
  const state = states['cua-driver'];
  if (!state?.enabled || state.mcpOwnership) return false;

  const runtime = configuredCuaDriverRuntime(states);
  if (!runtime.installed) return false;
  const settings = readMcpSettingsFile(getMcpSettingsPath());
  const currentCuaDriver = settings.mcpServers['cua-driver'];
  if (
    !currentCuaDriver ||
    settings.mcpServers['computer-use'] !== undefined ||
    ![BRAND.appId, 'cc.newcc.app'].some((bundleId) =>
      isDeepStrictEqual(currentCuaDriver, buildCuaDriverMcpConfig(runtime, bundleId))
    )
  ) {
    return false;
  }

  states['cua-driver'] = {
    ...state,
    installed: true,
    binaryPath: runtime.binaryPath,
    installationSource: runtime.provenance === 'managed-state' ? 'verified-release' : 'system',
    mcpOwnership: {
      active: true,
      managedCuaDriver: currentCuaDriver,
      hadPreviousCuaDriver: false,
      hadPreviousComputerUse: false,
    },
  };
  return true;
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Sync MCP configs for all installed builtin plugins (call on app start)
 */
export function syncAllBuiltinMcpConfigs(): void {
  const states = readStateFile();
  let changed = adoptExactLegacyCuaMcpOwnership(states);
  for (const [id, state] of Object.entries(states)) {
    if (state.installed || state.enabled) {
      const shouldEnable =
        id === 'cua-driver'
          ? state.enabled !== false && configuredCuaDriverRuntime(states).installed
          : state.enabled !== false;
      // Legacy state without an ownership record cannot authorize writes to
      // user MCP keys. It remains visible but must be reinstalled explicitly.
      if (id === 'cua-driver' && !state.mcpOwnership) continue;
      const nextOwnership = syncMcpConfigForPlugin(id, shouldEnable, state);
      if (!isDeepStrictEqual(nextOwnership, state.mcpOwnership)) {
        states[id] = { ...state, mcpOwnership: nextOwnership };
        changed = true;
      }
    }
  }
  if (changed) writeStateFile(states);
}

export async function updateVersionCoupledBuiltinPlugins(): Promise<void> {
  const states = readStateFile();
  const state = states['cua-driver'];
  if (!state?.enabled) return;

  const runtime = configuredCuaDriverRuntime(states);
  const approvedVersion = approvedCuaDriverRelease()?.version;
  const versionComparison = compareReleaseVersions(runtime.version, approvedVersion);
  if (
    !runtime.installed ||
    !isCuaDriverManagedRuntime(runtime, cuaDriverInstallRoot()) ||
    versionComparison === null ||
    versionComparison >= 0
  ) {
    return;
  }
  await installOrUpdateBuiltinPlugin('cua-driver');
}

/**
 * List all built-in plugins with their current state.
 */
export function listBuiltinPlugins(): BuiltinPluginInfo[] {
  const states = readStateFile();

  // Private development bundles are omitted from redistributable installers.
  // Do not offer a non-installable placeholder or change a user's saved choice.
  const available = app.isPackaged
    ? BUILTIN_DEFINITIONS.filter(
        (def) =>
          def.kind !== 'local-bundle' ||
          !def.cachedSourcePath ||
          findBundledPlugin(def.cachedSourcePath)
      )
    : BUILTIN_DEFINITIONS;
  return available.map((def): BuiltinPluginInfo => {
    const state = states[def.id];
    const base = {
      id: def.id,
      name: def.name,
      description: def.description,
      kind: def.kind,
      repository: def.repository,
      homepage: def.homepage,
      ...(def.id === 'cua-driver' || def.id === 'superpowers'
        ? { updatePolicy: 'application' as const }
        : {}),
    };

    if (def.kind === 'tool-group') {
      return {
        ...base,
        enabled: state?.enabled !== false,
        status: 'available' as const,
        installed: true,
        installable: false,
        canUninstall: false,
        installationSource: 'builtin',
        canUpdate: false,
      };
    }

    if (def.kind === 'external-mcp') {
      const runtime = configuredCuaDriverRuntime(states);
      const approvedRelease = approvedCuaDriverRelease();
      const approvedVersion = approvedRelease?.version;
      const releaseChannel = approvedRelease?.releaseChannel;
      if (!runtime.installed) {
        return {
          ...base,
          enabled: false,
          status: 'not-installed' as const,
          installed: false,
          installable: true,
          canUninstall: false,
          installationSource: 'verified-release',
          canUpdate: false,
          approvedVersion,
          releaseChannel,
          updateAvailable: false,
          canRepair: false,
          canInstallManaged: false,
          runtimeHealth: buildCuaDriverHealth({ runtime, enabled: false }),
        };
      }
      const isConfigured = state?.enabled === true;
      const versionComparison = compareReleaseVersions(runtime.version, approvedVersion);
      const isManaged = isCuaDriverManagedRuntime(runtime, cuaDriverInstallRoot());
      const updateAvailable = versionComparison !== null && versionComparison < 0;
      return {
        ...base,
        enabled: isConfigured && state?.enabled !== false,
        status: 'available' as const,
        installed: true,
        installable: true,
        canUninstall: isManaged,
        installationSource: isManaged ? 'verified-release' : 'system',
        version: runtime.version,
        approvedVersion,
        releaseChannel,
        updateAvailable,
        canUpdate: updateAvailable,
        canRepair: isManaged && versionComparison === 0,
        canRepairIntegration: isConfigured && state?.mcpOwnership?.active !== true,
        canInstallManaged: !isManaged && versionComparison === 0,
        path: runtime.binaryPath,
        runtimeHealth: buildCuaDriverHealth({ runtime, enabled: isConfigured }),
      };
    }

    if (def.kind === 'skills-package') {
      const bundledPath = def.cachedSourcePath ? findBundledPlugin(def.cachedSourcePath) : null;
      if (!bundledPath) {
        return {
          ...base,
          enabled: false,
          status: 'not-installed' as const,
          installed: false,
          installable: false,
          canUninstall: false,
          installationSource: 'bundled',
          canUpdate: false,
        };
      }
      const isInstalled = state?.installed === true;
      return {
        ...base,
        enabled: isInstalled ? state?.enabled !== false : false,
        status: isInstalled ? ('available' as const) : ('not-installed' as const),
        installed: isInstalled,
        installable: true,
        canUninstall: isInstalled,
        installationSource: 'bundled',
        version: basename(bundledPath),
        canUpdate: false,
        path: isInstalled ? bundledPath : undefined,
      };
    }

    // Local bundles are resolved only from this installation.
    const bundledPath = def.cachedSourcePath ? findBundledPlugin(def.cachedSourcePath) : null;
    if (!bundledPath) {
      return {
        ...base,
        enabled: false,
        status: 'not-installed' as const,
        installed: false,
        installable: false,
        canUninstall: false,
        installationSource: 'bundled',
        canUpdate: false,
      };
    }
    const isInstalled = state?.installed === true;
    return {
      ...base,
      enabled: isInstalled ? state?.enabled !== false : false,
      status: isInstalled ? ('available' as const) : ('not-installed' as const),
      installed: isInstalled,
      installable: true,
      canUninstall: isInstalled,
      installationSource: 'bundled',
      version: basename(bundledPath),
      canUpdate: false,
      path: isInstalled ? bundledPath : undefined,
    };
  });
}

/**
 * Return only enabled app-bundled packages that can contribute Skills.
 * This hot path is used while building agent instructions, so it deliberately
 * does not enumerate or execute external MCP runtimes such as CUA Driver.
 */
export function listEnabledBuiltinSkillSources(): Array<{
  pluginId: string;
  pluginName: string;
  rootPath: string;
}> {
  const states = readStateFile();
  return BUILTIN_DEFINITIONS.flatMap((definition) => {
    if (definition.kind !== 'skills-package' && definition.kind !== 'local-bundle') return [];
    const state = states[definition.id];
    if (state?.installed !== true || state.enabled === false || !definition.cachedSourcePath) {
      return [];
    }
    const rootPath = findBundledPlugin(definition.cachedSourcePath);
    return rootPath ? [{ pluginId: definition.id, pluginName: definition.name, rootPath }] : [];
  });
}

/**
 * Toggle a built-in plugin's enabled state.
 */
export function setBuiltinPluginEnabled(id: string, enabled: boolean): BuiltinPluginInfo[] {
  const def = BUILTIN_DEFINITIONS.find((d) => d.id === id);
  if (!def) throw new Error(`Unknown built-in plugin: ${id}`);

  const states = readStateFile();
  if (
    (def.kind === 'local-bundle' || def.kind === 'skills-package') &&
    enabled &&
    states[id]?.installed !== true
  ) {
    throw new Error(`Built-in plugin "${id}" must be installed before it can be enabled.`);
  }
  if (def.kind === 'external-mcp' && enabled) {
    const runtime = configuredCuaDriverRuntime(states);
    if (!runtime.installed) {
      throw new Error(runtime.error || 'CUA Driver is not installed.');
    }
  }
  const previousState = states[id];
  const nextState: BuiltinPluginState = {
    ...states[id],
    enabled,
    ...(def.kind === 'external-mcp' && enabled
      ? {
          installed: true,
          binaryPath: configuredCuaDriverRuntime(states).binaryPath,
          installationSource: states[id]?.installationSource ?? ('system' as const),
        }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  const settingsPath = def.kind === 'external-mcp' ? getMcpSettingsPath() : null;
  const settingsBefore = settingsPath ? readMcpSettingsFile(settingsPath) : null;
  try {
    nextState.mcpOwnership = syncMcpConfigForPlugin(id, enabled, nextState);
    states[id] = nextState;
    writeStateFile(states);
  } catch (error) {
    if (settingsPath && settingsBefore) {
      mutateMcpSettingsFile(settingsPath, (settings) => {
        restoreMcpServerEntry(settings, 'cua-driver', settingsBefore.mcpServers['cua-driver']);
        restoreMcpServerEntry(settings, 'computer-use', settingsBefore.mcpServers['computer-use']);
      });
    }
    if (previousState) states[id] = previousState;
    else delete states[id];
    refreshTrustedCuaRuntimeOwnership();
    throw error;
  }

  return listBuiltinPlugins();
}

/**
 * Remove Oria's integration state for an installable built-in plugin.
 * App-bundled resources and externally installed applications are immutable
 * inputs here; only Oria state, MCP activation, and its managed runtime root
 * may be removed.
 */
export function uninstallBuiltinPlugin(id: string): BuiltinPluginInfo[] {
  const def = BUILTIN_DEFINITIONS.find((candidate) => candidate.id === id);
  if (!def) throw new Error(`Unknown built-in plugin: ${id}`);
  if (def.kind === 'tool-group') {
    throw new Error(`Built-in tool group "${id}" can be disabled but not uninstalled.`);
  }

  const states = readStateFile();
  const previousState = states[id];
  const settingsPath = def.kind === 'external-mcp' ? getMcpSettingsPath() : null;
  const previousSettings = settingsPath ? readMcpSettingsFile(settingsPath) : null;
  const previousCuaServer = previousSettings?.mcpServers['cua-driver'];
  const previousComputerUseServer = previousSettings?.mcpServers['computer-use'];
  const managedRoot = def.kind === 'external-mcp' ? cuaDriverInstallRoot() : null;
  const managedRemoval = managedRoot ? beginCuaDriverManagedRemoval(managedRoot) : null;
  try {
    if (def.kind === 'external-mcp') {
      syncMcpConfigForPlugin(id, false, previousState ?? { enabled: false });
    }
    delete states[id];
    writeStateFile(states);
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    try {
      const latestStates = readStateFile();
      if (previousState) latestStates[id] = previousState;
      else delete latestStates[id];
      writeStateFile(latestStates);
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError);
    }
    if (settingsPath) {
      try {
        mutateMcpSettingsFile(settingsPath, (settings) => {
          restoreMcpServerEntry(settings, 'cua-driver', previousCuaServer);
          restoreMcpServerEntry(settings, 'computer-use', previousComputerUseServer);
        });
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    try {
      managedRemoval?.rollback();
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError);
    }
    refreshTrustedCuaRuntimeOwnership();
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        `${error instanceof Error ? error.message : String(error)} Built-in uninstall rollback also failed.`
      );
    }
    throw error;
  }

  try {
    managedRemoval?.commit();
  } catch {
    throw new CuaDriverManagedCleanupError();
  }

  return listBuiltinPlugins();
}

/**
 * Activate an app-bundled plugin or Skill package. The package is versioned and
 * shipped through Electron extraResources, so first-run installation is offline.
 */
function installLocalBundle(def: BuiltinPluginDefinition): BuiltinPluginInfo[] {
  // Plugin files are bundled in resources/plugins/builtin/
  // "Install" just enables the plugin and marks it as installed in state.
  const bundledPath = findBundledPlugin(def.cachedSourcePath!);
  if (!bundledPath) {
    throw new Error(
      `Bundled plugin "${def.id}" not found. The plugin files may be missing from the app resources.`
    );
  }

  const states = readStateFile();
  states[def.id] = {
    enabled: true,
    updatedAt: new Date().toISOString(),
    lastCommit: basename(bundledPath),
    installed: true,
    installationSource: 'bundled',
  };
  writeStateFile(states);
  return listBuiltinPlugins();
}

async function installOrUpdateBuiltinPluginImpl(
  id: string,
  forceReinstall: boolean
): Promise<BuiltinPluginInfo[]> {
  const def = BUILTIN_DEFINITIONS.find((d) => d.id === id);
  if (!def) throw new Error(`Unknown built-in plugin: ${id}`);

  // Handle app-bundled plugins and Skill packages without a first-run network dependency.
  if ((def.kind === 'local-bundle' || def.kind === 'skills-package') && def.cachedSourcePath) {
    return installLocalBundle(def);
  }

  if (def.kind === 'external-mcp') {
    const states = readStateFile();
    const currentRuntime = configuredCuaDriverRuntime(states);
    let lastPhase: CuaDriverManagedInstallPhase | undefined;
    let terminalCode: CuaDriverManagedInstallCode | undefined;
    try {
      await installCuaDriverRuntime({
        installRoot: cuaDriverInstallRoot(),
        currentRuntime,
        forceReinstall,
        onState: (state) => {
          if ((CUA_DRIVER_MANAGED_INSTALL_PHASES as readonly string[]).includes(state.phase)) {
            lastPhase = state.phase as CuaDriverManagedInstallPhase;
          }
          if (
            state.phase === 'failed' &&
            (CUA_DRIVER_MANAGED_INSTALL_CODES as readonly string[]).includes(state.errorCode ?? '')
          ) {
            terminalCode = state.errorCode as CuaDriverManagedInstallCode;
          }
        },
        activate: async (runtime) => {
          const stateBeforeActivation = readStateFile()[id];
          const settingsPath = getMcpSettingsPath();
          const settingsBeforeActivation = readMcpSettingsFile(settingsPath);
          const previousCuaServer = settingsBeforeActivation.mcpServers['cua-driver'];
          const previousComputerUseServer = settingsBeforeActivation.mcpServers['computer-use'];
          let restored = false;

          const restore = () => {
            if (restored) return;
            const latestStates = readStateFile();
            if (stateBeforeActivation) latestStates[id] = stateBeforeActivation;
            else delete latestStates[id];
            writeStateFile(latestStates);

            mutateMcpSettingsFile(settingsPath, (latestSettings) => {
              restoreMcpServerEntry(latestSettings, 'cua-driver', previousCuaServer);
              restoreMcpServerEntry(latestSettings, 'computer-use', previousComputerUseServer);
            });
            refreshTrustedCuaRuntimeOwnership();
            restored = true;
          };

          try {
            const latestStates = readStateFile();
            const enabledAfterInstall = stateBeforeActivation?.installed
              ? stateBeforeActivation.enabled
              : true;
            const nextState: BuiltinPluginState = {
              ...stateBeforeActivation,
              enabled: enabledAfterInstall,
              installed: true,
              updatedAt: new Date().toISOString(),
              lastCommit: runtime.version,
              binaryPath: runtime.binaryPath,
              updateAvailable: false,
              installationSource:
                runtime.provenance === 'verified-system' ? 'system' : 'verified-release',
            };
            nextState.mcpOwnership = enabledAfterInstall
              ? activateCuaMcpConfig(stateBeforeActivation?.mcpOwnership, true, runtime)
              : retargetInactiveCuaMcpOwnership(stateBeforeActivation?.mcpOwnership, runtime);
            latestStates[id] = nextState;
            writeStateFile(latestStates);
          } catch (error) {
            try {
              restore();
            } catch (restoreError) {
              throw new AggregateError(
                [error, restoreError],
                `${error instanceof Error ? error.message : String(error)} Activation rollback also failed.`
              );
            }
            throw error;
          }

          return { rollback: async () => restore() };
        },
      });
    } catch (error) {
      if (lastPhase && terminalCode) {
        throw new CuaDriverManagedInstallError(lastPhase, terminalCode);
      }
      throw error;
    }
    return listBuiltinPlugins();
  }

  throw new Error(`Built-in plugin "${id}" is not installable.`);
}

export function installOrUpdateBuiltinPlugin(id: string): Promise<BuiltinPluginInfo[]> {
  return installOrUpdateBuiltinPluginImpl(id, false);
}

export function repairBuiltinPlugin(id: string): Promise<BuiltinPluginInfo[]> {
  const plugin = listBuiltinPlugins().find((candidate) => candidate.id === id);
  if (!plugin || plugin.kind !== 'external-mcp' || !plugin.canRepair) {
    throw new Error(`Built-in plugin "${id}" does not have a repairable managed runtime.`);
  }
  return installOrUpdateBuiltinPluginImpl(id, true);
}

export function repairBuiltinIntegration(id: string): BuiltinPluginInfo[] {
  if (id !== 'cua-driver') {
    throw new Error(`Built-in plugin "${id}" does not expose a repairable MCP integration.`);
  }

  const states = readStateFile();
  const previousState = states[id];
  const runtime = configuredCuaDriverRuntime(states);
  if (!runtime.installed || !runtime.trusted) {
    throw new Error(runtime.error || 'A verified CUA Driver runtime is required.');
  }

  const settingsPath = getMcpSettingsPath();
  const previousSettings = readMcpSettingsFile(settingsPath);
  try {
    const nextState: BuiltinPluginState = {
      ...previousState,
      enabled: true,
      installed: true,
      updatedAt: new Date().toISOString(),
      lastCommit: runtime.version,
      binaryPath: runtime.binaryPath,
      installationSource: isCuaDriverManagedRuntime(runtime, cuaDriverInstallRoot())
        ? 'verified-release'
        : 'system',
    };
    nextState.mcpOwnership = activateCuaMcpConfig(previousState?.mcpOwnership, true, runtime);
    states[id] = nextState;
    writeStateFile(states);
    refreshTrustedCuaRuntimeOwnership();
  } catch (error) {
    mutateMcpSettingsFile(settingsPath, (settings) => {
      settings.mcpServers = structuredClone(previousSettings.mcpServers);
    });
    const latestStates = readStateFile();
    if (previousState) latestStates[id] = previousState;
    else delete latestStates[id];
    writeStateFile(latestStates);
    refreshTrustedCuaRuntimeOwnership();
    throw error;
  }

  return listBuiltinPlugins();
}
