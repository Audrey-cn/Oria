/**
 * Read-only curated connector registries: strict JSON parsing plus an
 * HTTPS/SSRF-safe multi-source loader. One broken source never fails the rest.
 */
import { readFileSync } from 'node:fs';
import {
  buildConnectorInstallPreview,
  type ConnectorDeclaredToolPreview,
  type ConnectorManifestTool,
  type ConnectorTransport,
} from './connector-permission-policy';

const REGISTRY_SCHEMA_VERSION = 1;
const MAX_REGISTRY_BYTES = 4 * 1024 * 1024;
const MAX_REGISTRY_ENTRIES = 1000;
const CONNECTOR_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal'];

export interface CuratedConnectorRegistryEntry {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  transport: ConnectorTransport;
  command?: string;
  args?: readonly string[];
  url?: string;
  envKeys: readonly string[];
  permissions: readonly string[];
  tools: readonly ConnectorDeclaredToolPreview[];
}

export interface ParsedConnectorRegistry {
  source: string;
  connectors: readonly CuratedConnectorRegistryEntry[];
}

export interface ConnectorRegistrySourceError {
  source: string;
  message: string;
}

export interface ConnectorRegistryMergeResult {
  connectors: readonly (CuratedConnectorRegistryEntry & { source: string })[];
  errors: readonly ConnectorRegistrySourceError[];
}

export type ConnectorRegistrySource =
  | { kind: 'inline'; label: string; json: string }
  | { kind: 'file'; path: string; label?: string }
  | { kind: 'url'; url: string; label?: string };

export type ConnectorRegistryFetch = (
  url: string,
  init: { redirect: 'error' }
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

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

function isSafeString(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    !hasControlChars(value)
  );
}

function readStringArray(value: unknown, label: string, maxLength = 128): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => !isSafeString(item, maxLength))) {
    throw new Error(`${label} is invalid`);
  }
  return [...new Set(value)];
}

function readOptionalUrl(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (!isSafeString(value, 4096) || !URL.canParse(value)) throw new Error(`${label} is invalid`);
  const protocol = new URL(value).protocol;
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error(`${label} scheme is not HTTP(S)`);
  }
  return value;
}

function readEntry(raw: unknown): CuratedConnectorRegistryEntry {
  if (!isRecord(raw)) throw new Error('entry must be an object');
  if (!isSafeString(raw.id, 128) || !CONNECTOR_KEY_PATTERN.test(raw.id)) {
    throw new Error('entry id is invalid');
  }
  if (!isSafeString(raw.name, 256)) throw new Error(`entry "${raw.id}" name is invalid`);
  if (raw.transport !== 'stdio' && raw.transport !== 'http' && raw.transport !== 'sse') {
    throw new Error(`entry "${raw.id}" transport is invalid`);
  }
  const description =
    raw.description === undefined
      ? undefined
      : isSafeString(raw.description, 4096)
        ? raw.description
        : (() => {
            throw new Error(`entry "${raw.id}" description is invalid`);
          })();
  const homepage = readOptionalUrl(raw.homepage, `entry "${raw.id}" homepage`);
  if (
    raw.args !== undefined &&
    (!Array.isArray(raw.args) || raw.args.some((arg) => typeof arg !== 'string'))
  ) {
    throw new Error(`entry "${raw.id}" args are invalid`);
  }
  const envKeys = readStringArray(raw.envKeys ?? [], `entry "${raw.id}" env keys`);
  if (envKeys.some((key) => !ENV_KEY_PATTERN.test(key))) {
    throw new Error(`entry "${raw.id}" env keys are invalid`);
  }
  const permissions =
    raw.permissions === undefined
      ? []
      : readStringArray(raw.permissions, `entry "${raw.id}" permissions`);
  const tools = raw.tools as readonly ConnectorManifestTool[] | undefined;
  const url = readOptionalUrl(raw.url, `entry "${raw.id}" url`);
  const transport = raw.transport;

  // Reuse the install-preview validator so registry and preview cannot drift.
  const preview = buildConnectorInstallPreview({
    id: raw.id,
    name: raw.name,
    transport,
    ...(typeof raw.command === 'string' ? { command: raw.command } : {}),
    ...(Array.isArray(raw.args) ? { args: raw.args as string[] } : {}),
    ...(url !== undefined ? { url } : {}),
    envKeys,
    permissions,
    ...(Array.isArray(tools) ? { tools } : {}),
  });
  if (preview.transport !== transport) {
    throw new Error(`entry "${raw.id}" transport is invalid`);
  }
  return Object.freeze({
    id: preview.connectorId,
    name: preview.name,
    ...(description !== undefined ? { description } : {}),
    ...(homepage !== undefined ? { homepage } : {}),
    transport,
    ...(typeof raw.command === 'string' ? { command: raw.command } : {}),
    ...(Array.isArray(raw.args) ? { args: Object.freeze([...(raw.args as string[])]) } : {}),
    ...(url !== undefined ? { url } : {}),
    envKeys: Object.freeze([...preview.requiredEnvKeys]),
    permissions: Object.freeze([...permissions]),
    tools: Object.freeze(preview.declaredTools.map((tool) => Object.freeze(tool))),
  });
}

/** Strict, allowlisted parse. Unknown fields are discarded, not forwarded. */
export function parseCuratedConnectorRegistry(
  jsonText: string,
  sourceLabel: string
): ParsedConnectorRegistry {
  if (!isSafeString(sourceLabel, 256)) throw new TypeError('Registry source label is invalid.');
  if (typeof jsonText !== 'string' || Buffer.byteLength(jsonText, 'utf8') > MAX_REGISTRY_BYTES) {
    throw new Error(`Connector registry "${sourceLabel}" is too large.`);
  }
  let root: unknown;
  try {
    root = JSON.parse(jsonText);
  } catch {
    throw new Error(`Connector registry "${sourceLabel}" is not valid JSON.`);
  }
  try {
    if (!isRecord(root) || root.schemaVersion !== REGISTRY_SCHEMA_VERSION) {
      throw new Error('unsupported schema version');
    }
    if (!Array.isArray(root.connectors) || root.connectors.length > MAX_REGISTRY_ENTRIES) {
      throw new Error('connectors are invalid');
    }
    const connectors = root.connectors.map(readEntry);
    if (new Set(connectors.map((connector) => connector.id)).size !== connectors.length) {
      throw new Error('duplicate connector id');
    }
    return { source: sourceLabel, connectors: Object.freeze(connectors) };
  } catch (error) {
    throw new Error(
      `Connector registry "${sourceLabel}" is invalid: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const [a, b] = parts.map(Number);
  if (parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }
  if (host.startsWith('[') && host.endsWith(']')) {
    const ipv6 = host.slice(1, -1);
    if (ipv6 === '::' || ipv6 === '::1') return true;
    if (/^f[cd]/.test(ipv6)) return true;
    if (/^fe[89ab]/.test(ipv6)) return true;
    const mapped = ipv6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIpv4(mapped[1]);
    const mappedHex = ipv6.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const high = parseInt(mappedHex[1], 16);
      const low = parseInt(mappedHex[2], 16);
      return isPrivateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    return false;
  }
  if (isPrivateIpv4(host)) return true;
  // A single-label host can only resolve through local/private DNS.
  return !host.includes('.');
}

/**
 * Validates an outbound registry URL. Literal loopback/private addresses,
 * private DNS suffixes and single-label hosts are rejected.
 *
 * shortcut: DNS names are not resolved here, so a public hostname that
 * resolves to a private address (rebinding) needs a resolving fetch guard.
 */
export function assertSafeConnectorRegistryUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Connector registry URL is invalid.');
  }
  if (url.protocol !== 'https:') {
    throw new Error('Connector registry URL must use HTTPS.');
  }
  if (url.username || url.password) {
    throw new Error('Connector registry URL must not contain credentials.');
  }
  if (isPrivateHost(url.hostname)) {
    throw new Error('Connector registry URL must not target a loopback or private host.');
  }
  return url;
}

function sourceLabelFor(source: ConnectorRegistrySource): string {
  if (source.label !== undefined) return source.label;
  return source.kind === 'url' ? source.url : source.kind === 'file' ? source.path : 'inline';
}

/** Loads sources sequentially so merge order and first-wins dedup stay deterministic. */
export async function loadConnectorRegistrySources(
  sources: readonly ConnectorRegistrySource[],
  fetchImpl?: ConnectorRegistryFetch
): Promise<ConnectorRegistryMergeResult> {
  const connectors: Array<CuratedConnectorRegistryEntry & { source: string }> = [];
  const errors: ConnectorRegistrySourceError[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const label = sourceLabelFor(source);
    try {
      let jsonText: string;
      if (source.kind === 'inline') {
        jsonText = source.json;
      } else if (source.kind === 'file') {
        jsonText = readFileSync(source.path, 'utf8');
      } else {
        assertSafeConnectorRegistryUrl(source.url);
        const response = await (fetchImpl ?? ((url, init) => fetch(url, init)))(source.url, {
          redirect: 'error',
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        jsonText = await response.text();
      }
      const parsed = parseCuratedConnectorRegistry(jsonText, label);
      for (const connector of parsed.connectors) {
        if (seen.has(connector.id)) continue;
        seen.add(connector.id);
        connectors.push({ ...connector, source: label });
      }
    } catch (error) {
      errors.push({
        source: label,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { connectors: Object.freeze(connectors), errors: Object.freeze(errors) };
}
