import {
  connectorInstallState,
  websiteForConnector,
  connectorRoute,
  connectorVerificationHint,
  isManagedBuiltinConnector,
  normalizeCapabilityId,
  type ConnectorRoute,
} from '../../shared/connector-discovery';
import { setupKind, setupPriority, type SetupKind } from '../../shared/connector-setup';
import {
  CONNECTOR_STOREFRONT,
  type ConnectorTemplate,
  type ConnectorTier,
} from '../../shared/connector-storefront-catalog';
import { isEnabled } from '../../shared/featureFlags';
import type {
  OriaCoreMcpCatalogEntry,
  OriaCoreMcpServer,
} from '../oria-engine/capability-hub-tools';

export type AgentConnectorStatus =
  'connected' | 'needs_config' | 'disabled' | 'available' | 'unverified';

export interface AgentConnectorFieldStatus {
  key: string;
  labelZh: string;
  labelEn: string;
  secret: boolean;
  isSet: boolean;
}

export interface AgentConnectorSummary {
  id: string;
  name: string;
  tier: ConnectorTier;
  source: 'storefront' | 'custom-mcp';
  status: AgentConnectorStatus;
  zhDescription: string;
  enDescription: string;
  configuredServerName?: string;
  route?: ConnectorRoute;
  setup?: SetupKind;
  websiteAvailable?: true;
  requiredFields?: AgentConnectorFieldStatus[];
  setupHint?: { zh: string; en: string };
}

export interface AgentConnectorsRequest {
  profile?: unknown;
  query?: unknown;
  status?: unknown;
}

const VALID_PROFILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const VALID_STATUS_FILTERS = new Set(['all', 'connected', 'available', 'needs_config']);

const CONNECTOR_SEARCH_ALIASES: Record<string, readonly string[]> = {
  gmail: ['mail', 'email', 'google', '邮件', '邮箱', '谷歌邮箱'],
  'google-drive': ['drive', 'gdrive', '网盘', '云盘', '谷歌云盘'],
  'google-calendar': ['calendar', 'gcal', '日历', '日程', '谷歌日历'],
  'google-docs': ['docs', 'gdocs', '文档', '谷歌文档'],
  'google-sheets': ['sheets', 'gsheets', '表格', '电子表格'],
  'google-super': [
    'googlesuper',
    'google super',
    'composio',
    '谷歌',
    '邮件',
    '日历',
    '云盘',
    '文档',
    '表格',
  ],
  github: ['git', 'repo', 'pr', 'issue', '代码', '仓库'],
  notion: ['wiki', 'notes', '笔记', '知识库', '文档'],
  slack: ['chat', '消息', '群聊'],
  linear: ['issue', 'ticket', '任务', '工单'],
  figma: ['design', 'ui', '设计稿', '原型'],
  supabase: ['db', 'postgres', '数据库'],
  postgresql: ['postgres', 'pg', 'sql', '数据库'],
  'chrome-devtools': ['chrome', 'browser', 'devtools', '浏览器', '调试'],
  'playwright-browser': ['playwright', 'browser', '浏览器', '自动化'],
  'rpe-harness': ['rpe', 'workflow', '工作流'],
};

// Consume only public discovery metadata. In particular, do not inspect env,
// headers, command arguments, URLs, or the user's local credential files.
type Entry = Pick<
  OriaCoreMcpCatalogEntry,
  'name' | 'description' | 'transport' | 'authType' | 'installed' | 'enabled' | 'browserSignIn'
> & {
  requiredEnv: { name: string }[];
};
type Server = Pick<
  OriaCoreMcpServer,
  'name' | 'enabled' | 'transport' | 'auth' | 'matchesLocalTemplate'
>;
type Catalog = { entries: Entry[]; servers: Server[] };
export type ConnectorCatalogReader = (profile: string) => Promise<Catalog>;

interface DiscoveryItem extends Omit<AgentConnectorSummary, 'status'> {
  template?: ConnectorTemplate;
  entry?: Entry;
  server?: Server;
}

function discover(catalog: Catalog): DiscoveryItem[] {
  const items: DiscoveryItem[] = [];
  const aliases = new Map<string, DiscoveryItem>();
  const add = (item: DiscoveryItem, catalogId?: string) => {
    items.push(item);
    aliases.set(normalizeCapabilityId(item.id), item);
    if (catalogId) aliases.set(normalizeCapabilityId(catalogId), item);
  };
  for (const item of CONNECTOR_STOREFRONT) {
    add({ ...item, source: 'storefront' }, item.mcpCatalogId);
  }
  for (const entry of catalog.entries) {
    if (isManagedBuiltinConnector(entry.name)) continue;
    const item = aliases.get(normalizeCapabilityId(entry.name));
    if (item) {
      if (item.tier === 'mcp') item.entry = entry;
      continue;
    }
    const description = entry.description.slice(0, 240);
    add({
      id: entry.name,
      name: entry.name,
      tier: 'mcp',
      source: 'storefront',
      zhDescription: description,
      enDescription: description,
      entry,
    });
  }
  for (const server of catalog.servers) {
    if (isManagedBuiltinConnector(server.name)) continue;
    const item = aliases.get(normalizeCapabilityId(server.name));
    if (item) {
      item.server = server;
      continue;
    }
    add({
      id: server.name,
      name: server.name,
      tier: 'mcp',
      source: 'custom-mcp',
      zhDescription: '自定义 MCP 连接器',
      enDescription: 'Custom MCP connector',
      server,
    });
  }
  return items;
}

function summarize(item: DiscoveryItem): AgentConnectorSummary {
  const { id, name, tier, source, zhDescription, enDescription, entry, server, template } = item;
  const base = { id, name, tier, source, zhDescription, enDescription };
  if (tier === 'bundled' && (id === 'oria-core' || id === 'ponytail')) {
    return { ...base, status: 'connected' };
  }
  if (id === 'playwright-browser' && !isEnabled('enableBrowser')) {
    return { ...base, status: 'disabled' };
  }
  const status = connectorInstallState(server, entry);
  const route = connectorRoute(server, entry, template);
  return {
    ...base,
    status,
    ...(server && { configuredServerName: server.name }),
    ...(tier === 'mcp' && { route }),
    ...(tier === 'mcp' &&
      websiteForConnector(id, entry, template, server) && { websiteAvailable: true as const }),
    ...(status === 'unverified' && { setupHint: connectorVerificationHint(route, template) }),
    // Setup requirements apply only to a new installation. The catalog
    // carries no evidence that a required key is missing in this profile.
    ...(status === 'available' &&
      (entry || template) && {
        setup: setupKind(item, entry),
        ...(!entry && template && { setupHint: template.setupHint }),
      }),
  };
}

function matchesQuery(item: AgentConnectorSummary, query: string): boolean {
  if (!query) return true;
  return [
    item.id,
    item.name,
    item.zhDescription,
    item.enDescription,
    item.configuredServerName ?? '',
    ...(Object.hasOwn(CONNECTOR_SEARCH_ALIASES, item.id) ? CONNECTOR_SEARCH_ALIASES[item.id] : []),
  ].some((text) => text.toLowerCase().includes(query));
}

export async function getAgentConnectors(
  rawInput: AgentConnectorsRequest,
  readCatalog?: ConnectorCatalogReader
) {
  const profile =
    rawInput.profile === undefined
      ? 'default'
      : typeof rawInput.profile === 'string'
        ? rawInput.profile.trim()
        : '';
  if (!VALID_PROFILE_RE.test(profile)) {
    return { ok: false as const, error: 'Invalid profile name.' };
  }
  const query =
    typeof rawInput.query === 'string' ? rawInput.query.trim().slice(0, 120).toLowerCase() : '';
  const statusFilter =
    typeof rawInput.status === 'string' && VALID_STATUS_FILTERS.has(rawInput.status.trim())
      ? rawInput.status.trim()
      : 'all';

  // The desktop tool has a five-second HTTP timeout. A cold or restarting
  // local runtime must not turn a failed lookup into an empty profile.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let catalog: Catalog | undefined;
  try {
    catalog = await Promise.race([
      readCatalog?.(profile),
      new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => resolve(undefined), 4_000);
      }),
    ]);
  } catch {
    // Return a fixed, credential-free response even for raw backend errors.
  } finally {
    clearTimeout(timeout);
  }
  if (!catalog) {
    return {
      ok: false as const,
      unavailable: true as const,
      error: 'Connector status is unavailable for this profile. Retry before suggesting setup.',
    };
  }
  const allItems = discover(catalog).map(summarize);
  const connectors = allItems.filter(
    (item) => matchesQuery(item, query) && (statusFilter === 'all' || item.status === statusFilter)
  );
  const rank = (item: AgentConnectorSummary) => (item.setup ? setupPriority[item.setup] : -1);
  connectors.sort((a, b) => rank(a) - rank(b));
  const count = (status: AgentConnectorStatus) =>
    allItems.filter((item) => item.status === status).length;
  return {
    ok: true as const,
    scope: 'desktop',
    profile,
    summary: {
      total: allItems.length,
      connected: count('connected'),
      needsConfig: count('needs_config'),
      available: count('available'),
      disabled: count('disabled'),
      unverified: count('unverified'),
    },
    connectors,
    actionCardHint:
      'Setup describes first use. Saved credentials may be reused. Unverified means installed. Authorization, tool loading and data access are unknown. Never request credentials in chat. For setup or verification, include an `oria-connector-action` fenced JSON block with {"connectorId":"<id>","name":"<Name>","action":"connect"}.',
  };
}
