import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  CONNECTOR_STOREFRONT,
  type ConnectorStorefrontItem,
  type ConnectorTier,
} from '../../shared/connector-storefront-catalog';
import { isEnabled } from '../../shared/featureFlags';

export type AgentConnectorStatus = 'connected' | 'needs_config' | 'disabled' | 'available';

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

function normalizeId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^oria-/, '')
    .replace(/-mcp$/, '');
}

function readEnvKeySet(filePath: string): Set<string> {
  const keys = new Set<string>();
  if (!existsSync(filePath)) return keys;
  try {
    const content = readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line
        .slice(0, eq)
        .replace(/^export\s+/i, '')
        .trim();
      const rawValue = line.slice(eq + 1).trim();
      const unquoted =
        (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
        (rawValue.startsWith("'") && rawValue.endsWith("'"))
          ? rawValue.slice(1, -1).trim()
          : rawValue;
      if (key && unquoted.length > 0) keys.add(key);
    }
  } catch {
    // Ignore unreadable or malformed .env; fail-closed as unset.
  }
  return keys;
}

interface ParsedMcpServer {
  name: string;
  enabled: boolean;
  envKeys: Set<string>;
}

function readMcpServers(configPath: string): ParsedMcpServer[] {
  if (!existsSync(configPath)) return [];
  try {
    const parsed = parseYaml(readFileSync(configPath, 'utf8')) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const rawServers = parsed.mcp_servers;
    if (!rawServers || typeof rawServers !== 'object' || Array.isArray(rawServers)) return [];
    const list: ParsedMcpServer[] = [];
    for (const [name, config] of Object.entries(rawServers)) {
      if (!config || typeof config !== 'object' || Array.isArray(config)) continue;
      const record = config as Record<string, unknown>;
      const envKeys = new Set<string>();
      if (record.env && typeof record.env === 'object' && !Array.isArray(record.env)) {
        for (const [envKey, envVal] of Object.entries(record.env as Record<string, unknown>)) {
          if (typeof envVal === 'string' && envVal.trim().length > 0) {
            envKeys.add(envKey);
          }
        }
      }
      if (record.headers && typeof record.headers === 'object' && !Array.isArray(record.headers)) {
        for (const [headerKey, headerVal] of Object.entries(
          record.headers as Record<string, unknown>
        )) {
          if (
            headerKey.toLowerCase() === 'authorization' &&
            typeof headerVal === 'string' &&
            headerVal.trim().length > 0
          ) {
            envKeys.add('__AUTH_HEADER__');
          }
        }
      }
      list.push({
        name,
        enabled: record.enabled !== false,
        envKeys,
      });
    }
    return list;
  } catch {
    return [];
  }
}

function findMatchingServer(
  item: ConnectorStorefrontItem,
  servers: readonly ParsedMcpServer[]
): ParsedMcpServer | undefined {
  const candidates = new Set<string>([normalizeId(item.id)]);
  if (item.mcpCatalogId) candidates.add(normalizeId(item.mcpCatalogId));
  return servers.find((server) => candidates.has(normalizeId(server.name)));
}

function bundledStatus(
  item: ConnectorStorefrontItem,
  matchedServer: ParsedMcpServer | undefined
): AgentConnectorStatus {
  if (item.id === 'oria-core' || item.id === 'ponytail') return 'connected';
  if (item.id === 'playwright-browser')
    return isEnabled('enableBrowser') ? 'connected' : 'available';
  if (item.id === 'rpe-harness') {
    if (matchedServer) return matchedServer.enabled ? 'connected' : 'disabled';
    return 'available';
  }
  return matchedServer ? (matchedServer.enabled ? 'connected' : 'disabled') : 'available';
}

function matchesQuery(item: AgentConnectorSummary, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  const haystacks = [
    item.id,
    item.name,
    item.zhDescription,
    item.enDescription,
    item.configuredServerName ?? '',
    ...(CONNECTOR_SEARCH_ALIASES[item.id] ?? []),
  ];
  return haystacks.some((text) => text.toLowerCase().includes(normalized));
}

export function getAgentConnectors(
  rawInput: AgentConnectorsRequest = {},
  options: { oriaCoreHome?: string } = {}
) {
  const profileRaw = typeof rawInput.profile === 'string' ? rawInput.profile.trim() : 'default';
  const profile = profileRaw || 'default';
  if (profile !== 'default' && !VALID_PROFILE_RE.test(profile)) {
    return { ok: false as const, error: 'Invalid profile name.' };
  }
  const query = typeof rawInput.query === 'string' ? rawInput.query.trim().slice(0, 120) : '';
  const statusFilter =
    typeof rawInput.status === 'string' && VALID_STATUS_FILTERS.has(rawInput.status.trim())
      ? rawInput.status.trim()
      : 'all';

  const oriaCoreHome = options.oriaCoreHome?.trim();
  const profileDir = oriaCoreHome
    ? profile === 'default'
      ? oriaCoreHome
      : path.join(oriaCoreHome, 'profiles', profile)
    : undefined;

  const rootEnvKeys = oriaCoreHome
    ? readEnvKeySet(path.join(oriaCoreHome, '.env'))
    : new Set<string>();
  const profileEnvKeys =
    profileDir && profileDir !== oriaCoreHome
      ? readEnvKeySet(path.join(profileDir, '.env'))
      : new Set<string>();
  const combinedEnvKeys = new Set<string>([...rootEnvKeys, ...profileEnvKeys]);
  const configuredServers = profileDir ? readMcpServers(path.join(profileDir, 'config.yaml')) : [];
  const matchedServerNames = new Set<string>();

  const allItems: AgentConnectorSummary[] = CONNECTOR_STOREFRONT.map((item) => {
    const matchedServer = findMatchingServer(item, configuredServers);
    if (matchedServer) matchedServerNames.add(matchedServer.name);

    const requiredFields = item.template?.requiredEnv.map((field) => ({
      key: field.name,
      labelZh: field.label.zh,
      labelEn: field.label.en,
      secret: field.secret,
      isSet: Boolean(
        combinedEnvKeys.has(field.name) ||
        matchedServer?.envKeys.has(field.name) ||
        (item.template?.transport === 'http' &&
          item.template.bearerTokenEnv === field.name &&
          matchedServer?.envKeys.has('__AUTH_HEADER__'))
      ),
    }));

    let status: AgentConnectorStatus;
    if (item.tier === 'bundled') {
      status = bundledStatus(item, matchedServer);
    } else if (!matchedServer) {
      status = 'available';
    } else if (!matchedServer.enabled) {
      status = 'disabled';
    } else if (requiredFields?.some((field) => !field.isSet)) {
      status = 'needs_config';
    } else {
      status = 'connected';
    }

    return {
      id: item.id,
      name: item.name,
      tier: item.tier,
      source: 'storefront',
      status,
      zhDescription: item.zhDescription,
      enDescription: item.enDescription,
      ...(matchedServer ? { configuredServerName: matchedServer.name } : {}),
      ...(requiredFields?.length ? { requiredFields } : {}),
      ...(item.template?.setupHint ? { setupHint: item.template.setupHint } : {}),
    };
  });

  // Include user-configured custom MCP servers not already represented in CONNECTOR_STOREFRONT.
  for (const server of configuredServers) {
    if (matchedServerNames.has(server.name)) continue;
    allItems.push({
      id: server.name,
      name: server.name,
      tier: 'mcp',
      source: 'custom-mcp',
      status: server.enabled ? 'connected' : 'disabled',
      zhDescription: '自定义 MCP 连接器',
      enDescription: 'Custom MCP connector',
      configuredServerName: server.name,
    });
  }

  const filtered = allItems.filter((item) => {
    if (!matchesQuery(item, query)) return false;
    if (statusFilter === 'all') return true;
    return item.status === statusFilter;
  });

  const summary = {
    total: allItems.length,
    connected: allItems.filter((item) => item.status === 'connected').length,
    needsConfig: allItems.filter((item) => item.status === 'needs_config').length,
    available: allItems.filter((item) => item.status === 'available').length,
  };

  return {
    ok: true as const,
    scope: 'desktop',
    profile,
    summary,
    connectors: filtered,
    actionCardHint:
      'To help the user connect or configure a connector directly in Oria Desktop, include an `oria-connector-action` fenced JSON block: {"connectorId":"<id>","name":"<Name>","action":"connect"}.',
  };
}
