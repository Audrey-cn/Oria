/**
 * The complete public connector status contract shared by main, preload and renderer.
 * Main-only owner, package, transport and account identifiers must never be added here.
 */

export const CONNECTOR_RUNTIME_STATUSES = [
  'disabled',
  'needs-setup',
  'connecting',
  'discovering',
  'ready',
  'degraded',
  'error',
] as const;

export const CONNECTOR_ERROR_CODES = [
  'adapter_unavailable',
  'integrity_mismatch',
  'discovery_failed',
  'runtime_lost',
] as const;

export type ConnectorDeclarationKind = 'mcp' | 'app' | 'hook';
export type ConnectorRuntimeStatus = (typeof CONNECTOR_RUNTIME_STATUSES)[number];
export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number];
export type ConnectorAccountState = 'not-required' | 'required' | 'authorized' | 'expired';

export interface ConnectorRuntimeSnapshot {
  entryId: string;
  pluginId: string;
  kind: ConnectorDeclarationKind;
  status: ConnectorRuntimeStatus;
  requiredComponents: readonly string[];
  accountState: ConnectorAccountState;
  toolCount?: number;
  errorCode?: ConnectorErrorCode;
}

export interface ConnectorSnapshotEnvelope {
  epoch: string;
  revision: number;
  entries: readonly ConnectorRuntimeSnapshot[];
}

export const BOOTSTRAP_CONNECTOR_SNAPSHOT: ConnectorSnapshotEnvelope = Object.freeze({
  epoch: 'bootstrap',
  revision: 0,
  entries: Object.freeze([]),
});

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STATUS_SET = new Set<string>(CONNECTOR_RUNTIME_STATUSES);
const ERROR_CODE_SET = new Set<string>(CONNECTOR_ERROR_CODES);
const KIND_SET = new Set<string>(['mcp', 'app', 'hook']);
const ACCOUNT_STATE_SET = new Set<string>(['not-required', 'required', 'authorized', 'expired']);
const APP_STATUSES = new Set<ConnectorRuntimeStatus>([
  'disabled',
  'needs-setup',
  'degraded',
  'error',
]);
const MAX_ENTRIES = 10_000;
const MAX_REQUIRED_COMPONENTS = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function publicEntry(value: unknown): ConnectorRuntimeSnapshot {
  if (!isRecord(value)) throw new TypeError('Connector snapshot entry must be an object.');
  if (typeof value.entryId !== 'string' || !UUID_PATTERN.test(value.entryId)) {
    throw new TypeError('Connector snapshot entry id is invalid.');
  }
  if (typeof value.pluginId !== 'string' || !SAFE_ID_PATTERN.test(value.pluginId)) {
    throw new TypeError('Connector snapshot plugin id is invalid.');
  }
  if (typeof value.kind !== 'string' || !KIND_SET.has(value.kind)) {
    throw new TypeError('Connector snapshot kind is invalid.');
  }
  if (typeof value.status !== 'string' || !STATUS_SET.has(value.status)) {
    throw new TypeError('Connector snapshot status is invalid.');
  }
  const kind = value.kind as ConnectorDeclarationKind;
  const status = value.status as ConnectorRuntimeStatus;
  if (kind === 'app' && !APP_STATUSES.has(status)) {
    throw new TypeError('Unsupported connector kinds cannot report an active runtime status.');
  }
  if (
    !Array.isArray(value.requiredComponents) ||
    value.requiredComponents.length > MAX_REQUIRED_COMPONENTS ||
    value.requiredComponents.some(
      (component) => typeof component !== 'string' || !SAFE_ID_PATTERN.test(component)
    )
  ) {
    throw new TypeError('Connector snapshot required components are invalid.');
  }
  const requiredComponents = [...new Set(value.requiredComponents as string[])].sort((a, b) =>
    a.localeCompare(b)
  );
  if (typeof value.accountState !== 'string' || !ACCOUNT_STATE_SET.has(value.accountState)) {
    throw new TypeError('Connector snapshot account state is invalid.');
  }
  const accountState = value.accountState as ConnectorAccountState;
  if (kind !== 'app' && accountState !== 'not-required') {
    throw new TypeError('Connector snapshot account state is invalid for this connector kind.');
  }
  if (kind === 'app' && accountState !== 'not-required' && status !== 'needs-setup') {
    throw new TypeError('Connector snapshot account state is invalid for this status.');
  }
  const toolCount = value.toolCount;
  if (kind === 'mcp' && status === 'ready' && toolCount === undefined) {
    throw new TypeError('A ready connector requires a valid tool count.');
  }
  if (
    toolCount !== undefined &&
    (kind !== 'mcp' ||
      status !== 'ready' ||
      !Number.isSafeInteger(toolCount) ||
      Number(toolCount) < 0)
  ) {
    throw new TypeError('Connector snapshot tool count is invalid.');
  }
  const errorCode = value.errorCode;
  if (
    errorCode !== undefined &&
    (typeof errorCode !== 'string' || !ERROR_CODE_SET.has(errorCode))
  ) {
    throw new TypeError('Connector snapshot error code is invalid.');
  }
  if (status === 'ready' && errorCode !== undefined) {
    throw new TypeError('A ready connector cannot report an error code.');
  }

  return Object.freeze({
    entryId: value.entryId,
    pluginId: value.pluginId,
    kind,
    status,
    requiredComponents: Object.freeze(requiredComponents),
    accountState,
    ...(toolCount !== undefined ? { toolCount: Number(toolCount) } : {}),
    ...(errorCode !== undefined ? { errorCode: errorCode as ConnectorErrorCode } : {}),
  });
}

/** Validate and copy through a strict allowlist. Unknown/internal fields are discarded. */
export function serializeConnectorSnapshot(value: unknown): ConnectorSnapshotEnvelope {
  if (!isRecord(value)) throw new TypeError('Connector snapshot must be an object.');
  const isBootstrap = value.epoch === 'bootstrap';
  if (
    typeof value.epoch !== 'string' ||
    (!isBootstrap && !UUID_PATTERN.test(value.epoch)) ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 0 ||
    !Array.isArray(value.entries) ||
    value.entries.length > MAX_ENTRIES
  ) {
    throw new TypeError('Connector snapshot envelope is invalid.');
  }
  if (isBootstrap && (value.revision !== 0 || value.entries.length !== 0)) {
    throw new TypeError('Connector bootstrap snapshot is invalid.');
  }

  const entries = value.entries.map(publicEntry).sort((left, right) => {
    const plugin = left.pluginId.localeCompare(right.pluginId);
    const kind = left.kind.localeCompare(right.kind);
    return plugin || kind || left.entryId.localeCompare(right.entryId);
  });
  if (new Set(entries.map((entry) => entry.entryId)).size !== entries.length) {
    throw new TypeError('Connector snapshot contains duplicate entries.');
  }
  return Object.freeze({
    epoch: value.epoch,
    revision: Number(value.revision),
    entries: Object.freeze(entries),
  });
}
