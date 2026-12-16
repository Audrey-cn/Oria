import { CONNECTOR_STOREFRONT } from '../../shared/connector-storefront-catalog';
import {
  record,
  requiredString,
  nullableString,
  optionalBoolean,
  optionalNonNegativeInteger,
  stringArray,
} from './capability-hub-parsers';

export interface OriaCoreMcpServer {
  name: string;
  transport: string;
  command: string | null;
  args: string[];
  url: string | null;
  enabled: boolean;
  tools: string[] | null;
  auth?: string;
  browserSignInUnavailable?: boolean;
  matchesLocalTemplate?: true;
}

export interface OriaCoreMcpRequiredEnvField {
  name: string;
  prompt: string | null;
  required: boolean;
}

export interface OriaCoreMcpCatalogEntry {
  name: string;
  browserSignIn?: 'google' | 'microsoft' | 'github' | 'x';
  description: string;
  source: string;
  transport: string;
  authType: string;
  installed: boolean;
  enabled: boolean;
  needsInstall: boolean;
  requiredEnv: OriaCoreMcpRequiredEnvField[];
}

export interface OriaCoreMcpCatalogDiagnostic {
  name: string;
  kind: string;
  message: string;
}

export interface OriaCoreMcpCatalogState {
  servers: OriaCoreMcpServer[];
  entries: OriaCoreMcpCatalogEntry[];
  diagnostics: OriaCoreMcpCatalogDiagnostic[];
}

function requiredEnvFields(value: unknown, field: string): OriaCoreMcpRequiredEnvField[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`Oria Core returned an invalid ${field}`);
  return value.map((entry, index) => {
    const item = record(entry, `${field}[${index}]`);
    return {
      name: requiredString(item.name, `${field}[${index}].name`),
      prompt: nullableString(item.prompt, `${field}[${index}].prompt`),
      required: optionalBoolean(item.required, `${field}[${index}].required`, false),
    };
  });
}

function mcpServerToolNames(value: unknown, field: string): string[] | null {
  if (value === null || value === undefined) return null;
  // Runtime status rows expose a count, while configuration rows expose
  // selected names or a Oria Core filter object ({ include, exclude, resources, prompts }).
  // A count or exclude-only filter cannot establish a finite list of selected tools.
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return null;
  if (typeof value === 'object' && !Array.isArray(value)) {
    const filter = value as Record<string, unknown>;
    if (Object.keys(filter).length === 0) return null;
    const hasFilterKey =
      'include' in filter || 'exclude' in filter || 'resources' in filter || 'prompts' in filter;
    if (!hasFilterKey) throw new Error(`Oria Core returned an invalid ${field}`);
    if (filter.exclude !== undefined && filter.exclude !== null) {
      if (typeof filter.exclude === 'string') {
        requiredString(filter.exclude, `${field}.exclude`);
      } else if (Array.isArray(filter.exclude)) {
        filter.exclude.forEach((entry, index) =>
          requiredString(entry, `${field}.exclude[${index}]`)
        );
      } else {
        throw new Error(`Oria Core returned an invalid ${field}.exclude`);
      }
    }
    if (filter.include !== undefined && filter.include !== null) {
      if (typeof filter.include === 'string') {
        return [requiredString(filter.include, `${field}.include`)];
      }
      if (Array.isArray(filter.include)) {
        return filter.include.map((entry, index) =>
          requiredString(entry, `${field}.include[${index}]`)
        );
      }
      throw new Error(`Oria Core returned an invalid ${field}.include`);
    }
    return null;
  }
  if (!Array.isArray(value)) throw new Error(`Oria Core returned an invalid ${field}`);
  return value.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    if (typeof entry === 'string') return requiredString(entry, itemField);
    const tool = record(entry, itemField);
    nullableString(tool.description, `${itemField}.description`);
    return requiredString(tool.name, `${itemField}.name`);
  });
}

export function parseOriaCoreMcpServerListPayload(payload: unknown): OriaCoreMcpServer[] {
  const row = record(payload, 'mcp server list');
  const servers = row.servers;
  if (!Array.isArray(servers)) throw new Error('Oria Core returned an invalid mcp server list');
  return servers.map((entry, index) => {
    const server = record(entry, `mcp server[${index}]`);
    const name = requiredString(server.name, `mcp server[${index}].name`);
    const command = nullableString(server.command, `mcp server[${index}].command`);
    const args = stringArray(server.args, `mcp server[${index}].args`);
    // Discovery consumers can identify an installed template without inspecting
    // command arguments or accepting a server-supplied claim to be a built-in.
    const template = CONNECTOR_STOREFRONT.find((item) => item.id === name)?.template;
    const matchesLocalTemplate =
      server.transport === 'stdio' &&
      !server.url &&
      template?.transport === 'stdio' &&
      command === template.command &&
      args.length === template.args.length &&
      args.every((arg, i) => arg === template.args[i]);
    return {
      name,
      transport: typeof server.transport === 'string' ? server.transport : 'stdio',
      command,
      args,
      ...(matchesLocalTemplate && { matchesLocalTemplate: true as const }),
      url: nullableString(server.url, `mcp server[${index}].url`),
      enabled: optionalBoolean(server.enabled, `mcp server[${index}].enabled`, true),
      ...(typeof server.auth === 'string' ? { auth: server.auth } : {}),
      ...(server.browser_sign_in_unavailable === true &&
        server.auth === 'oauth' &&
        ((server.transport === 'stdio' &&
          (server.name === 'microsoft-365' || server.name === 'onedrive')) ||
          (server.transport === 'http' && (server.name === 'github' || server.name === 'x'))) && {
          browserSignInUnavailable: true,
        }),
      tools: mcpServerToolNames(server.tools, `mcp server[${index}].tools`),
    };
  });
}

export function parseOriaCoreMcpCatalogPayload(payload: unknown): {
  entries: OriaCoreMcpCatalogEntry[];
  diagnostics: OriaCoreMcpCatalogDiagnostic[];
} {
  const row = record(payload, 'mcp catalog');
  const entries = row.entries;
  if (!Array.isArray(entries)) throw new Error('Oria Core returned an invalid mcp catalog');
  const diagnostics = Array.isArray(row.diagnostics) ? row.diagnostics : [];
  return {
    entries: entries.map((entry, index) => {
      const item = record(entry, `mcp catalog entry[${index}]`);
      const name = requiredString(item.name, `mcp catalog entry[${index}].name`);
      const provider = item.browser_sign_in;
      const supportsSignIn =
        ((provider === 'github' || provider === 'x') &&
          name === provider &&
          item.transport === 'http' &&
          item.auth_type === 'oauth' &&
          item.url ===
            (name === 'github'
              ? 'https://api.githubcopilot.com/mcp/readonly'
              : 'https://api.x.com/mcp?read_only=true')) ||
        (provider === 'google' &&
          item.transport === 'http' &&
          item.auth_type === 'oauth' &&
          ['gmail', 'google-calendar', 'google-drive', 'google-docs', 'google-sheets'].includes(
            name
          )) ||
        (provider === 'microsoft' &&
          item.transport === 'stdio' &&
          (name === 'microsoft-365' || name === 'onedrive'));
      return {
        name,
        ...(supportsSignIn && !item.installed ? { browserSignIn: provider } : {}),
        description: typeof item.description === 'string' ? item.description : '',
        source: typeof item.source === 'string' ? item.source : '',
        transport: typeof item.transport === 'string' ? item.transport : 'stdio',
        authType: typeof item.auth_type === 'string' ? item.auth_type : 'none',
        installed: optionalBoolean(item.installed, `mcp catalog entry[${index}].installed`, false),
        enabled: optionalBoolean(item.enabled, `mcp catalog entry[${index}].enabled`, false),
        needsInstall: optionalBoolean(
          item.needs_install,
          `mcp catalog entry[${index}].needs_install`,
          false
        ),
        requiredEnv: requiredEnvFields(
          item.required_env,
          `mcp catalog entry[${index}].required_env`
        ),
      };
    }),
    diagnostics: diagnostics.map((entry, index) => {
      const item = record(entry, `mcp catalog diagnostic[${index}]`);
      return {
        name: typeof item.name === 'string' ? item.name : '',
        kind: typeof item.kind === 'string' ? item.kind : '',
        message: typeof item.message === 'string' ? item.message : '',
      };
    }),
  };
}

export interface OriaCoreMcpToolInfo {
  name: string;
  description: string;
}

export interface OriaCoreMcpTestResult {
  ok: boolean;
  error: string | null;
  tools: OriaCoreMcpToolInfo[];
  prompts: number;
  resources: number;
}

export interface OriaCoreMcpOAuthFlow {
  flowId: string;
  serverName: string;
  status: 'starting' | 'authorization_required' | 'approved' | 'error';
  authorizationUrl: string | null;
  userCode?: string;
  error: string | null;
  tools: OriaCoreMcpToolInfo[] | null;
}

export interface OriaCoreMcpCatalogInstallResult {
  ok: boolean;
  name: string | null;
  pid: number | null;
  action: string | null;
  background: boolean;
}

function parseOriaCoreMcpToolList(value: unknown, field: string): OriaCoreMcpToolInfo[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Oria Core returned an invalid ${field}`);
  return value.map((entry, index) => {
    const tool = record(entry, `${field}[${index}]`);
    return {
      name: requiredString(tool.name, `${field}[${index}].name`),
      description: typeof tool.description === 'string' ? tool.description : '',
    };
  });
}

export function parseOriaCoreMcpTestPayload(payload: unknown): OriaCoreMcpTestResult {
  const row = record(payload, 'mcp test result');
  return {
    ok: optionalBoolean(row.ok, 'mcp test result ok', false),
    error: nullableString(row.error, 'mcp test result error'),
    tools: parseOriaCoreMcpToolList(row.tools, 'mcp test result tools'),
    prompts: optionalNonNegativeInteger(row.prompts, 'mcp test result prompts', 0),
    resources: optionalNonNegativeInteger(row.resources, 'mcp test result resources', 0),
  };
}

export function parseOriaCoreMcpOAuthFlowPayload(payload: unknown): OriaCoreMcpOAuthFlow {
  const row = record(payload, 'mcp oauth flow');
  const status = row.status;
  if (
    status !== 'starting' &&
    status !== 'authorization_required' &&
    status !== 'approved' &&
    status !== 'error'
  ) {
    throw new Error('Oria Core returned an invalid mcp oauth flow status');
  }
  const code = row.user_code;
  if (
    code !== undefined &&
    (typeof code !== 'string' ||
      !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) ||
      status !== 'authorization_required' ||
      row.server_name !== 'github' ||
      row.authorization_url !== 'https://github.com/login/device')
  ) {
    throw new Error('Invalid GitHub device authorization');
  }
  return {
    ...(typeof code === 'string' && { userCode: code }),
    flowId: requiredString(row.flow_id, 'mcp oauth flow flow_id'),
    serverName: requiredString(row.server_name, 'mcp oauth flow server_name'),
    status,
    authorizationUrl: nullableString(row.authorization_url, 'mcp oauth flow authorization_url'),
    error: nullableString(row.error, 'mcp oauth flow error'),
    tools:
      row.tools === null || row.tools === undefined
        ? null
        : parseOriaCoreMcpToolList(row.tools, 'mcp oauth flow tools'),
  };
}

export function parseOriaCoreMcpCatalogInstallPayload(
  payload: unknown
): OriaCoreMcpCatalogInstallResult {
  const row = record(payload, 'mcp catalog install');
  return {
    ok: optionalBoolean(row.ok, 'mcp catalog install ok', false),
    name: nullableString(row.name, 'mcp catalog install name'),
    pid:
      row.pid === null || row.pid === undefined
        ? null
        : optionalNonNegativeInteger(row.pid, 'mcp catalog install pid', 0),
    action: nullableString(row.action, 'mcp catalog install action'),
    background: optionalBoolean(row.background, 'mcp catalog install background', false),
  };
}

// ---------------------------------------------------------------------------
// Memory provider OAuth + reset.
// ---------------------------------------------------------------------------

export type OriaCoreTerminalBackendStatus = 'ready' | 'needs_setup' | 'unavailable';

export interface OriaCoreTerminalBackend {
  sshTarget?: { host: string; user: string; port: number };
  name: string;
  label: string;
  description: string;
  active: boolean;
  status: OriaCoreTerminalBackendStatus;
  detail: string;
}

export interface OriaCoreTerminalBackendState {
  active: string;
  backends: OriaCoreTerminalBackend[];
}

export interface OriaCoreTerminalBackendSelectResult {
  ok: boolean;
  backend: string;
}

export interface OriaCoreToolset {
  name: string;
  label: string;
  description: string;
  platform: string;
  platformLabel: string;
  enabled: boolean;
  available: boolean;
  configured: boolean;
  tools: string[];
}

export interface OriaCoreToolsetProviderEnv {
  key: string;
  prompt: string;
  url: string | null;
  defaultValue: string | null;
  isSet: boolean;
}

export interface OriaCoreToolsetProvider {
  name: string;
  badge: string;
  tag: string;
  envVars: OriaCoreToolsetProviderEnv[];
  postSetup: string | null;
  requiresNousAuth: boolean;
  isActive: boolean;
  status: string;
  webBackend: string | null;
  capabilities: string[];
}

export interface OriaCoreToolsetConfig {
  name: string;
  hasCategory: boolean;
  providers: OriaCoreToolsetProvider[];
  activeProvider: string | null;
  searchPinned?: boolean;
  extractPinned?: boolean;
  activeSearchBackend: string | null;
  activeExtractBackend: string | null;
}

export interface OriaCoreToolsetModel {
  id: string;
  display: string;
  speed: string;
  strengths: string;
  price: string;
}

export interface OriaCoreToolsetModels {
  name: string;
  hasModels: boolean;
  provider: string | null;
  plugin: string | null;
  models: OriaCoreToolsetModel[];
  current: string | null;
  default: string | null;
}

export interface OriaCoreToolsetToggleResult {
  ok: boolean;
  name: string;
  platform: string;
  enabled: boolean;
}

export interface OriaCoreToolsetProviderSelectResult {
  ok: boolean;
  name: string;
  provider: string;
  capability: string | null;
}

export interface OriaCoreToolsetModelSelectResult {
  ok: boolean;
  name: string;
  model: string;
  plugin: string | null;
}

const terminalBackendNames = new Set(['local', 'docker', 'singularity', 'modal', 'daytona', 'ssh']);
const terminalBackendStatuses = new Set(['ready', 'needs_setup', 'unavailable']);
const toolsetNamePattern = /^[a-z0-9][a-z0-9_-]{0,127}$/;

function terminalBackendName(value: unknown, field: string): string {
  const name = requiredString(value, field).trim().toLowerCase();
  if (!terminalBackendNames.has(name)) {
    throw new Error(`Oria Core returned an invalid ${field}`);
  }
  return name;
}

function terminalBackendStatus(value: unknown, field: string): OriaCoreTerminalBackendStatus {
  const status = requiredString(value, field).trim().toLowerCase();
  if (!terminalBackendStatuses.has(status)) {
    throw new Error(`Oria Core returned an invalid ${field}`);
  }
  return status as OriaCoreTerminalBackendStatus;
}

function toolsetName(value: unknown, field: string): string {
  const name = requiredString(value, field).trim();
  if (!toolsetNamePattern.test(name)) {
    throw new Error(`Oria Core returned an invalid ${field}`);
  }
  return name;
}

function providerEnvFields(value: unknown, field: string): OriaCoreToolsetProviderEnv[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`Oria Core returned an invalid ${field}`);
  return value.map((entry, index) => {
    const item = record(entry, `${field}[${index}]`);
    return {
      key: requiredString(item.key, `${field}[${index}].key`),
      prompt: typeof item.prompt === 'string' ? item.prompt : String(item.key),
      url: nullableString(item.url, `${field}[${index}].url`),
      defaultValue: nullableString(item.default, `${field}[${index}].default`),
      isSet: optionalBoolean(item.is_set, `${field}[${index}].is_set`, false),
    };
  });
}

export function parseOriaCoreTerminalBackendStatePayload(
  payload: unknown
): OriaCoreTerminalBackendState {
  const row = record(payload, 'terminal backend state');
  const backendsValue = row.backends;
  if (!Array.isArray(backendsValue)) {
    throw new Error('Oria Core returned an invalid terminal backend state');
  }
  const active = terminalBackendName(row.active, 'terminal backend active');
  const backends = backendsValue.map((entry, index) => {
    const backend = record(entry, `terminal backend[${index}]`);
    const name = terminalBackendName(backend.name, `terminal backend[${index}].name`);
    const target = backend.sshTarget as Record<string, unknown> | undefined;
    const sshTarget =
      name === 'ssh' &&
      typeof target?.host === 'string' &&
      typeof target.user === 'string' &&
      typeof target.port === 'number' &&
      Number.isInteger(target.port) &&
      target.port > 0 &&
      target.port <= 65535
        ? { host: target.host, user: target.user, port: target.port }
        : undefined;
    return {
      ...(sshTarget ? { sshTarget } : {}),
      name,
      label: typeof backend.label === 'string' ? backend.label : name,
      description: typeof backend.description === 'string' ? backend.description : '',
      active: optionalBoolean(backend.active, `terminal backend[${index}].active`, false),
      status: terminalBackendStatus(backend.status, `terminal backend[${index}].status`),
      detail: typeof backend.detail === 'string' ? backend.detail : '',
    };
  });
  const activeBackends = backends.filter((backend) => backend.active);
  if (activeBackends.length !== 1 || activeBackends[0].name !== active) {
    throw new Error('Oria Core returned an invalid terminal backend state');
  }
  return { active, backends };
}

export function parseOriaCoreTerminalBackendSelectPayload(
  payload: unknown,
  requestedBackend: string
): OriaCoreTerminalBackendSelectResult {
  const row = record(payload, 'terminal backend select');
  const backend = terminalBackendName(row.backend, 'terminal backend select backend');
  if (
    backend !== requestedBackend ||
    optionalBoolean(row.ok, 'terminal backend select ok', false) !== true
  ) {
    throw new Error(
      `Oria Core returned a mismatched terminal backend selection for ${requestedBackend}`
    );
  }
  return { ok: true, backend };
}

export function parseOriaCoreToolsetListPayload(payload: unknown): OriaCoreToolset[] {
  if (!Array.isArray(payload)) throw new Error('Oria Core returned an invalid toolset list');
  return payload.map((entry, index) => {
    const row = record(entry, `toolset[${index}]`);
    const name = toolsetName(row.name, `toolset[${index}].name`);
    return {
      name,
      label: typeof row.label === 'string' ? row.label : name,
      description: typeof row.description === 'string' ? row.description : '',
      platform: typeof row.platform === 'string' ? row.platform : 'cli',
      platformLabel: typeof row.platform_label === 'string' ? row.platform_label : '',
      enabled: optionalBoolean(row.enabled, `toolset[${index}].enabled`, false),
      available: optionalBoolean(row.available, `toolset[${index}].available`, false),
      configured: optionalBoolean(row.configured, `toolset[${index}].configured`, false),
      tools: stringArray(row.tools, `toolset[${index}].tools`),
    };
  });
}

export function parseOriaCoreToolsetTogglePayload(
  payload: unknown,
  requestedName: string
): OriaCoreToolsetToggleResult {
  const row = record(payload, 'toolset toggle');
  const name = toolsetName(row.name, 'toolset toggle name');
  if (name !== requestedName || optionalBoolean(row.ok, 'toolset toggle ok', false) !== true) {
    throw new Error(`Oria Core returned a mismatched toolset toggle for ${requestedName}`);
  }
  return {
    ok: true,
    name,
    platform: typeof row.platform === 'string' ? row.platform : 'cli',
    enabled: optionalBoolean(row.enabled, 'toolset toggle enabled', false),
  };
}

export function parseOriaCoreToolsetConfigPayload(
  payload: unknown,
  requestedName: string
): OriaCoreToolsetConfig {
  const row = record(payload, 'toolset config');
  const name = toolsetName(row.name, 'toolset config name');
  if (name !== requestedName) {
    throw new Error(`Oria Core returned a mismatched toolset config for ${requestedName}`);
  }
  const providersValue = row.providers;
  if (!Array.isArray(providersValue)) {
    throw new Error('Oria Core returned an invalid toolset config');
  }
  const providers = providersValue.map((entry, index) => {
    const provider = record(entry, `toolset provider[${index}]`);
    return {
      name: requiredString(provider.name, `toolset provider[${index}].name`),
      badge: typeof provider.badge === 'string' ? provider.badge : '',
      tag: typeof provider.tag === 'string' ? provider.tag : '',
      envVars: providerEnvFields(provider.env_vars, `toolset provider[${index}].env_vars`),
      postSetup: nullableString(provider.post_setup, `toolset provider[${index}].post_setup`),
      requiresNousAuth: optionalBoolean(
        provider.requires_nous_auth,
        `toolset provider[${index}].requires_nous_auth`,
        false
      ),
      isActive: optionalBoolean(provider.is_active, `toolset provider[${index}].is_active`, false),
      status: typeof provider.status === 'string' ? provider.status : '',
      webBackend: nullableString(provider.web_backend, `toolset provider[${index}].web_backend`),
      capabilities: stringArray(provider.capabilities, `toolset provider[${index}].capabilities`),
    };
  });
  return {
    name,
    hasCategory: optionalBoolean(row.has_category, 'toolset config has_category', false),
    providers,
    activeProvider: nullableString(row.active_provider, 'toolset config active_provider'),
    ...(typeof row.search_pinned === 'boolean' ? { searchPinned: row.search_pinned } : {}),
    ...(typeof row.extract_pinned === 'boolean' ? { extractPinned: row.extract_pinned } : {}),
    activeSearchBackend: nullableString(
      row.active_search_backend,
      'toolset config active_search_backend'
    ),
    activeExtractBackend: nullableString(
      row.active_extract_backend,
      'toolset config active_extract_backend'
    ),
  };
}

export function parseOriaCoreToolsetModelsPayload(
  payload: unknown,
  requestedName: string
): OriaCoreToolsetModels {
  const row = record(payload, 'toolset models');
  const name = toolsetName(row.name, 'toolset models name');
  if (name !== requestedName) {
    throw new Error(`Oria Core returned a mismatched toolset model catalog for ${requestedName}`);
  }
  const modelsValue = row.models;
  if (!Array.isArray(modelsValue)) {
    throw new Error('Oria Core returned an invalid toolset model catalog');
  }
  return {
    name,
    hasModels: optionalBoolean(row.has_models, 'toolset models has_models', false),
    provider: nullableString(row.provider, 'toolset models provider'),
    plugin: nullableString(row.plugin, 'toolset models plugin'),
    models: modelsValue.map((entry, index) => {
      const model = record(entry, `toolset model[${index}]`);
      const id = requiredString(model.id, `toolset model[${index}].id`);
      return {
        id,
        display: typeof model.display === 'string' ? model.display : id,
        speed: typeof model.speed === 'string' ? model.speed : '',
        strengths: typeof model.strengths === 'string' ? model.strengths : '',
        price: typeof model.price === 'string' ? model.price : '',
      };
    }),
    current: nullableString(row.current, 'toolset models current'),
    default: nullableString(row.default, 'toolset models default'),
  };
}

export function parseOriaCoreToolsetProviderSelectPayload(
  payload: unknown,
  requestedName: string,
  requestedProvider: string
): OriaCoreToolsetProviderSelectResult {
  const row = record(payload, 'toolset provider select');
  const name = toolsetName(row.name, 'toolset provider select name');
  const provider = requiredString(row.provider, 'toolset provider select provider');
  if (
    name !== requestedName ||
    provider !== requestedProvider ||
    optionalBoolean(row.ok, 'toolset provider select ok', false) !== true
  ) {
    throw new Error(
      `Oria Core returned a mismatched toolset provider selection for ${requestedName}/${requestedProvider}`
    );
  }
  return {
    ok: true,
    name,
    provider,
    capability: nullableString(row.capability, 'toolset provider select capability'),
  };
}

export function parseOriaCoreToolsetModelSelectPayload(
  payload: unknown,
  requestedName: string,
  requestedModel: string
): OriaCoreToolsetModelSelectResult {
  const row = record(payload, 'toolset model select');
  const name = toolsetName(row.name, 'toolset model select name');
  const model = requiredString(row.model, 'toolset model select model');
  if (
    name !== requestedName ||
    model !== requestedModel ||
    optionalBoolean(row.ok, 'toolset model select ok', false) !== true
  ) {
    throw new Error(
      `Oria Core returned a mismatched toolset model selection for ${requestedName}/${requestedModel}`
    );
  }
  return {
    ok: true,
    name,
    model,
    plugin: nullableString(row.plugin, 'toolset model select plugin'),
  };
}

// ---------------------------------------------------------------------------
// Simple mutation receipts shared by toggle/delete-style endpoints.
// ---------------------------------------------------------------------------
