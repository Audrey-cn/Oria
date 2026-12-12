/**
 * Pre-install permission audit and per-connector tool pruning.
 *
 * The preview deliberately copies only names, never environment values, so a
 * manifest can be rendered before anything is installed.
 */
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';

export const CONNECTOR_TRANSPORTS = ['stdio', 'http', 'sse'] as const;
export type ConnectorTransport = (typeof CONNECTOR_TRANSPORTS)[number];
export type ConnectorInstallTransport = ConnectorTransport | 'unknown';

export const CONNECTOR_TOOL_RISK_HINTS = ['read', 'write', 'network', 'exec'] as const;
export type ConnectorToolRiskHint = (typeof CONNECTOR_TOOL_RISK_HINTS)[number];

export interface ConnectorManifestTool {
  name: string;
  description?: string;
  riskHint?: ConnectorToolRiskHint;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    openWorldHint?: boolean;
  };
}

/** Loose manifest shape; only the audit-relevant fields are read. */
export interface ConnectorInstallManifest {
  id: string;
  name?: string;
  transport?: string;
  command?: string;
  args?: readonly string[];
  url?: string;
  /** Either an env map (values are ignored) or an explicit list of required keys. */
  env?: Record<string, string | undefined> | readonly string[];
  envKeys?: readonly string[];
  permissions?: readonly string[];
  tools?: readonly ConnectorManifestTool[];
}

export interface ConnectorDeclaredToolPreview {
  name: string;
  description?: string;
  riskHint: ConnectorToolRiskHint;
}

export interface ConnectorInstallPreview {
  connectorId: string;
  name: string;
  transport: ConnectorInstallTransport;
  requiredEnvKeys: string[];
  commandOrUrl: string;
  declaredTools: ConnectorDeclaredToolPreview[];
  warnings: string[];
}

const CONNECTOR_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RISK_HINTS = new Set<string>(CONNECTOR_TOOL_RISK_HINTS);
const MAX_DECLARED_TOOLS = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isSafeName(value: unknown, maxLength = 256): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    !hasControlChars(value)
  );
}

function normalizeTransport(value: unknown): ConnectorInstallTransport {
  return value === 'stdio' || value === 'http' || value === 'sse' ? value : 'unknown';
}

function deriveRiskHint(tool: ConnectorManifestTool): ConnectorToolRiskHint {
  if (tool.riskHint !== undefined) return tool.riskHint;
  const annotations = tool.annotations;
  if (annotations?.readOnlyHint) return 'read';
  if (annotations?.destructiveHint) return 'write';
  if (annotations?.openWorldHint) return 'network';
  const text = `${tool.name} ${tool.description ?? ''}`;
  if (
    /(^|[^a-z])(exec|execute|shell|bash|terminal|spawn|command|run|invoke)([^a-z]|$)/i.test(text)
  ) {
    return 'exec';
  }
  if (/(^|[^a-z])(http|https|fetch|request|web|url|network|download|api)([^a-z]|$)/i.test(text)) {
    return 'network';
  }
  if (
    /(^|[^a-z])(write|create|update|delete|remove|set|put|post|patch|move|copy|rename|commit|push|upload|install)([^a-z]|$)/i.test(
      text
    )
  ) {
    return 'write';
  }
  return 'read';
}

function readDeclaredTools(value: unknown, connectorId: string): ConnectorDeclaredToolPreview[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_DECLARED_TOOLS) {
    throw new TypeError(`Connector "${connectorId}" declares invalid tools.`);
  }
  const seen = new Set<string>();
  return value.map((raw) => {
    if (!isRecord(raw) || !isSafeName(raw.name, 256)) {
      throw new TypeError(`Connector "${connectorId}" declares an invalid tool name.`);
    }
    if (seen.has(raw.name)) {
      throw new TypeError(`Connector "${connectorId}" declares duplicate tool "${raw.name}".`);
    }
    seen.add(raw.name);
    const description =
      raw.description === undefined
        ? undefined
        : isSafeName(raw.description, 4096)
          ? raw.description
          : (() => {
              throw new TypeError(`Connector "${connectorId}" tool description is invalid.`);
            })();
    const riskHint = raw.riskHint;
    if (riskHint !== undefined && !RISK_HINTS.has(String(riskHint))) {
      throw new TypeError(`Connector "${connectorId}" tool risk hint is invalid.`);
    }
    return {
      name: raw.name,
      ...(description !== undefined ? { description } : {}),
      riskHint: deriveRiskHint({
        name: raw.name,
        ...(description !== undefined ? { description } : {}),
        ...(riskHint !== undefined ? { riskHint: riskHint as ConnectorToolRiskHint } : {}),
        ...(isRecord(raw.annotations) ? { annotations: raw.annotations as never } : {}),
      }),
    };
  });
}

function readEnvKeys(manifest: ConnectorInstallManifest, connectorId: string): string[] {
  const keys = new Set<string>();
  const add = (value: unknown) => {
    if (!isSafeName(value, 128) || !ENV_KEY_PATTERN.test(value)) {
      throw new TypeError(`Connector "${connectorId}" declares an invalid environment key.`);
    }
    keys.add(value);
  };
  if (manifest.envKeys !== undefined) {
    if (!Array.isArray(manifest.envKeys)) {
      throw new TypeError(`Connector "${connectorId}" declares invalid environment keys.`);
    }
    manifest.envKeys.forEach(add);
  }
  if (Array.isArray(manifest.env)) {
    manifest.env.forEach(add);
  } else if (manifest.env !== undefined) {
    if (!isRecord(manifest.env)) {
      throw new TypeError(`Connector "${connectorId}" declares an invalid environment.`);
    }
    Object.keys(manifest.env).forEach(add);
  }
  return [...keys].sort((left, right) => left.localeCompare(right));
}

function installWarnings(
  connectorId: string,
  transport: ConnectorInstallTransport,
  commandOrUrl: string,
  manifest: ConnectorInstallManifest,
  declaredTools: readonly ConnectorDeclaredToolPreview[]
): string[] {
  const warnings: string[] = [];
  if (transport === 'stdio') {
    warnings.push(
      `Connector "${connectorId}" runs a local process; the command executes with the app's privileges.`
    );
    if (/[|&;<>`$(){}\n]/.test(commandOrUrl)) {
      warnings.push(
        `Connector "${connectorId}" stdio command contains shell metacharacters and may execute a pipeline.`
      );
    }
    if (declaredTools.some((tool) => tool.riskHint === 'exec')) {
      warnings.push(`Connector "${connectorId}" declares tools that can execute commands.`);
    }
  } else if (transport === 'http' || transport === 'sse') {
    if (!/^https:/i.test(commandOrUrl)) {
      warnings.push(
        `Connector "${connectorId}" uses a non-HTTPS endpoint; traffic may be exposed in transit.`
      );
    }
  } else {
    warnings.push(
      `Connector "${connectorId}" declares an unknown transport; execution behavior cannot be audited.`
    );
  }
  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const wildcardPermission =
    permissions.some((permission) => typeof permission === 'string' && permission.includes('*')) ||
    declaredTools.some((tool) => tool.name === '*' || tool.name.includes('*'));
  if (wildcardPermission) {
    warnings.push(`Connector "${connectorId}" declares wildcard permissions.`);
  }
  return warnings;
}

export function buildConnectorInstallPreview(
  manifest: ConnectorInstallManifest
): ConnectorInstallPreview {
  if (
    !isRecord(manifest) ||
    !isSafeName(manifest.id, 128) ||
    !CONNECTOR_KEY_PATTERN.test(manifest.id)
  ) {
    throw new TypeError('Connector manifest id is invalid.');
  }
  const connectorId = manifest.id;
  const transport = normalizeTransport(manifest.transport);
  const args = manifest.args ?? [];
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
    throw new TypeError(`Connector "${connectorId}" declares invalid command arguments.`);
  }
  let commandOrUrl = '';
  if (transport === 'stdio') {
    if (!isSafeName(manifest.command, 4096)) {
      throw new TypeError(`Connector "${connectorId}" requires a command.`);
    }
    commandOrUrl = [manifest.command, ...args].join(' ');
  } else if (transport === 'http' || transport === 'sse') {
    if (!isSafeName(manifest.url, 4096) || !URL.canParse(manifest.url)) {
      throw new TypeError(`Connector "${connectorId}" requires a valid URL.`);
    }
    commandOrUrl = manifest.url;
  } else {
    commandOrUrl = manifest.url ?? manifest.command ?? '';
  }
  const declaredTools = readDeclaredTools(manifest.tools, connectorId);
  return {
    connectorId,
    name: isSafeName(manifest.name, 256) ? manifest.name : connectorId,
    transport,
    requiredEnvKeys: readEnvKeys(manifest, connectorId),
    commandOrUrl,
    declaredTools,
    warnings: installWarnings(connectorId, transport, commandOrUrl, manifest, declaredTools),
  };
}

export interface ConnectorToolPruningRecord {
  connectorId: string;
  disabledTools: readonly string[];
}

export interface ConnectorToolPruningSnapshot {
  schemaVersion: 1;
  connectors: readonly ConnectorToolPruningRecord[];
}

const PRUNING_SCHEMA_VERSION = 1;

function validatePruningRecord(value: unknown): ConnectorToolPruningRecord {
  if (!isRecord(value)) throw new Error('invalid pruning record');
  if (!isSafeName(value.connectorId, 128) || !CONNECTOR_KEY_PATTERN.test(value.connectorId)) {
    throw new Error('invalid connector id');
  }
  if (!Array.isArray(value.disabledTools)) throw new Error('invalid disabled tools');
  const disabledTools = [...new Set(value.disabledTools)];
  if (disabledTools.some((tool) => !isSafeName(tool, 256))) {
    throw new Error('invalid disabled tool');
  }
  return { connectorId: value.connectorId, disabledTools: disabledTools.sort() };
}

function validatePruningSnapshot(value: unknown): ConnectorToolPruningSnapshot {
  if (!isRecord(value) || value.schemaVersion !== PRUNING_SCHEMA_VERSION) {
    throw new Error('unsupported pruning store');
  }
  if (!Array.isArray(value.connectors)) throw new Error('invalid pruning store');
  const connectors = value.connectors
    .map(validatePruningRecord)
    .filter((record) => record.disabledTools.length > 0)
    .sort((left, right) => left.connectorId.localeCompare(right.connectorId));
  if (new Set(connectors.map((record) => record.connectorId)).size !== connectors.length) {
    throw new Error('duplicate pruning record');
  }
  return { schemaVersion: 1, connectors };
}

function assertSafePruningFile(path: string): void {
  const stat = lstatSync(path);
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    stat.nlink !== 1 ||
    (uid !== undefined && stat.uid !== uid) ||
    (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600)
  ) {
    throw new Error('Connector tool pruning store is unsafe.');
  }
}

/** Optional path-backed store; without a path it is process-local only. */
export class ConnectorToolPruningStore {
  private state: ConnectorToolPruningSnapshot = { schemaVersion: 1, connectors: [] };

  constructor(private readonly filePath?: string) {
    if (!filePath) return;
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    if (!existsSync(filePath)) return;
    assertSafePruningFile(filePath);
    try {
      this.state = validatePruningSnapshot(JSON.parse(readFileSync(filePath, 'utf8')));
    } catch {
      throw new Error('Connector tool pruning store is unreadable.');
    }
  }

  snapshot(): ConnectorToolPruningSnapshot {
    return structuredClone(this.state);
  }

  getConnectorDisabledTools(connectorId: string): readonly string[] {
    return (
      this.state.connectors.find((record) => record.connectorId === connectorId)?.disabledTools ??
      []
    );
  }

  isConnectorToolEnabled(connectorId: string, toolName: string): boolean {
    return !this.getConnectorDisabledTools(connectorId).includes(toolName);
  }

  setConnectorDisabledTools(
    connectorId: string,
    disabledTools: readonly string[]
  ): readonly string[] {
    if (!isSafeName(connectorId, 128) || !CONNECTOR_KEY_PATTERN.test(connectorId)) {
      throw new TypeError('Connector id is invalid.');
    }
    const next = validatePruningRecord({ connectorId, disabledTools }).disabledTools;
    this.commit({
      schemaVersion: 1,
      connectors: [
        ...this.state.connectors.filter((record) => record.connectorId !== connectorId),
        ...(next.length > 0 ? [{ connectorId, disabledTools: next }] : []),
      ],
    });
    return next;
  }

  flush(): void {
    if (this.filePath && existsSync(this.filePath)) {
      fsyncDirectorySync(dirname(this.filePath));
    }
  }

  private commit(candidate: ConnectorToolPruningSnapshot): void {
    const next = validatePruningSnapshot(candidate);
    if (this.filePath) {
      const directory = dirname(this.filePath);
      const temporary = join(directory, `.${randomUUID()}.tool-pruning.tmp`);
      try {
        writeFileSync(temporary, `${JSON.stringify(next)}\n`, { mode: 0o600, flag: 'wx' });
        chmodSync(temporary, 0o600);
        fsyncFileSync(temporary);
        renameSync(temporary, this.filePath);
        fsyncDirectorySync(directory);
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary);
      }
    }
    this.state = next;
  }
}

let defaultToolPruningStore = new ConnectorToolPruningStore();

export function getDefaultConnectorToolPruningStore(): ConnectorToolPruningStore {
  return defaultToolPruningStore;
}

export function configureDefaultConnectorToolPruningStore(store?: ConnectorToolPruningStore): void {
  defaultToolPruningStore = store ?? new ConnectorToolPruningStore();
}

export function setConnectorDisabledTools(
  connectorId: string,
  disabledTools: readonly string[]
): readonly string[] {
  return defaultToolPruningStore.setConnectorDisabledTools(connectorId, disabledTools);
}

export function getConnectorDisabledTools(connectorId: string): readonly string[] {
  return defaultToolPruningStore.getConnectorDisabledTools(connectorId);
}

export function isConnectorToolEnabled(connectorId: string, toolName: string): boolean {
  return defaultToolPruningStore.isConnectorToolEnabled(connectorId, toolName);
}
