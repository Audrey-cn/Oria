import type {
  ConnectorSnapshotRow,
  MarketplacePlugin,
  PluginItem,
} from '../../../../../features/plugin-management';
import type {
  CodexCreationKind,
  CodexManageItemDetailView,
  CodexManageRow,
  CodexMarketplaceRow,
  CodexPluginDetailView,
  CodexPluginIncludeItemView,
  CodexPluginInstallDialogView,
  CodexPluginManageTab,
  CodexPluginSource,
} from '../plugin-page-types';
import { isCodexConnectorManageRow } from '../plugin-page-types';
import {
  buildPluginIcon,
  categoryLabel,
  developerForInstalled,
  normalizePluginId,
} from './plugin-card-presenters';
import {
  buildMarketplaceRows,
  installedAppRows,
  installedMcpRows,
  installedSkillRows,
  marketplaceIncludes,
  marketplaceSkillRows,
} from './plugin-marketplace-presenters';

const CODEX_DETAIL_SECTIONS = [
  { title: 'Description' },
  { title: 'Information' },
  { title: 'Includes' },
  { title: 'Setup' },
] satisfies CodexPluginDetailView['sections'];

function installedIncludeGroups(plugin: PluginItem): CodexPluginDetailView['includeGroups'] {
  const manifest = plugin.manifest;
  return [
    {
      title: 'Skills',
      items: manifest?.skills.map((skill) => skill.name) ?? [],
    },
    {
      title: 'Tools',
      items: manifest?.tools ?? [],
    },
  ];
}

function marketplaceIncludeGroups(
  plugin: MarketplacePlugin
): CodexPluginDetailView['includeGroups'] {
  return [
    { title: 'Skills', items: plugin.skills ?? [] },
    { title: 'Tools', items: plugin.tools ?? [] },
  ];
}

function includeItemFromRow(row: CodexMarketplaceRow): CodexPluginIncludeItemView {
  return {
    id: row.id,
    pluginId: row.pluginId,
    kind: row.kind === 'plugin' ? 'tool' : row.kind,
    title: row.title,
    icon: row.icon,
    description: row.description,
    statusLabel: !row.installed
      ? 'Not installed'
      : !row.enabled
        ? 'Disabled'
        : row.kind === 'skill'
          ? 'Enabled'
          : 'Ready',
    actionLabel: !row.installed ? 'Install' : 'Open',
    row,
  };
}

function installedToolItems(plugin: PluginItem): CodexPluginIncludeItemView[] {
  return (plugin.manifest?.tools ?? []).map((tool) => ({
    id: `${plugin.id}:tool:${normalizePluginId(tool)}`,
    pluginId: plugin.id,
    kind: 'tool' as const,
    title: tool,
    icon: buildPluginIcon({
      id: tool,
      name: tool,
      category: 'tool',
      sourceKind: 'installed',
    }),
    description: `${plugin.name} tool`,
    statusLabel: 'Included' as const,
    actionLabel: 'Included' as const,
  }));
}

function buildInstalledDetailIncludeItems(plugin: PluginItem): CodexPluginIncludeItemView[] {
  const rows = [
    ...installedAppRows([plugin]),
    ...installedMcpRows([plugin]),
    ...installedSkillRows([plugin]),
  ].map(includeItemFromRow);
  return [...rows, ...installedToolItems(plugin)];
}

function buildMarketplaceDetailIncludeItems(
  plugin: MarketplacePlugin
): CodexPluginIncludeItemView[] {
  const needsAdapter =
    !plugin.installed &&
    (plugin.compatibility === 'needs-adapter' || plugin.installation === 'NOT_AVAILABLE');
  const iconInput = {
    id: plugin.id,
    name: plugin.name,
    category: plugin.category,
    sourceKind: 'marketplace' as const,
  };
  return [
    ...(plugin.skills ?? []).map((skill) => ({
      id: `${plugin.id}:skill:${normalizePluginId(skill)}`,
      pluginId: plugin.id,
      kind: 'skill' as const,
      title: skill,
      icon: buildPluginIcon({ ...iconInput, id: skill, name: skill, category: 'skill' }),
      description: `${plugin.name} skill`,
      statusLabel: needsAdapter ? ('Included' as const) : ('Not installed' as const),
      actionLabel: needsAdapter ? ('Included' as const) : ('Install' as const),
    })),
    ...(plugin.tools ?? []).map((tool) => ({
      id: `${plugin.id}:tool:${normalizePluginId(tool)}`,
      pluginId: plugin.id,
      kind: 'tool' as const,
      title: tool,
      icon: buildPluginIcon({ ...iconInput, id: tool, name: tool, category: 'tool' }),
      description: `${plugin.name} tool`,
      statusLabel: needsAdapter ? ('Included' as const) : ('Not installed' as const),
      actionLabel: needsAdapter ? ('Included' as const) : ('Install' as const),
    })),
  ];
}

function requiredConnections(
  _plugin: MarketplacePlugin
): CodexPluginInstallDialogView['requiredConnections'] {
  return [];
}

export function buildCodexPluginDetail(source: CodexPluginSource): CodexPluginDetailView {
  if (source.kind === 'installed') {
    const { plugin } = source;
    return {
      id: plugin.id,
      title: plugin.name,
      icon: buildPluginIcon({
        id: plugin.id,
        name: plugin.name,
        category: plugin.source,
        sourceKind: 'installed',
      }),
      description: plugin.description,
      developer: developerForInstalled(plugin),
      installed: true,
      enabled: plugin.enabled,
      primaryAction: plugin.enabled ? 'Try in chat' : 'Enable',
      menuActions: [
        'Share',
        'Copy link',
        'Edit',
        plugin.enabled ? 'Disable' : 'Enable',
        'Uninstall',
      ],
      sections: CODEX_DETAIL_SECTIONS,
      information: [
        { label: 'Capabilities', value: plugin.manifest?.permissions.join(', ') || 'Tools' },
        { label: 'Category', value: plugin.source === 'local' ? 'Local' : 'Bundled' },
        { label: 'Developer', value: developerForInstalled(plugin) },
      ],
      includes: installedIncludesLocal(plugin),
      includeGroups: installedIncludeGroups(plugin),
      includeItems: buildInstalledDetailIncludeItems(plugin),
    };
  }

  const { plugin } = source;
  const needsAdapter =
    !plugin.installed &&
    (plugin.compatibility === 'needs-adapter' || plugin.installation === 'NOT_AVAILABLE');
  const unsupported = plugin.unsupportedCapabilities ?? [];
  return {
    id: plugin.id,
    title: plugin.name,
    icon: buildPluginIcon({
      id: plugin.id,
      name: plugin.name,
      category: plugin.category,
      sourceKind: 'marketplace',
    }),
    description: plugin.description,
    developer: plugin.author,
    installed: plugin.installed,
    enabled: plugin.installed,
    primaryAction: plugin.installed ? 'Try in chat' : needsAdapter ? 'Needs adapter' : 'Install',
    ...(needsAdapter ? { unavailableCapabilities: [...unsupported] } : {}),
    menuActions: plugin.installed
      ? ['Share', 'Copy link', plugin.installed ? 'Disable' : 'Enable', 'Uninstall']
      : ['Share', 'Copy link'],
    sections: CODEX_DETAIL_SECTIONS,
    information: [
      { label: 'Capabilities', value: plugin.tags.join(', ') || 'Tools' },
      { label: 'Category', value: categoryLabel(plugin.category) },
      { label: 'Developer', value: plugin.author },
      { label: 'Source', value: plugin.sourceName || plugin.sourceId || 'Marketplace' },
    ],
    includes: marketplaceIncludes(plugin),
    includeGroups: marketplaceIncludeGroups(plugin),
    includeItems: buildMarketplaceDetailIncludeItems(plugin),
  };
}

function installedIncludesLocal(plugin: PluginItem) {
  const manifest = plugin.manifest;
  return [
    { label: 'Skills', value: String(manifest?.skills.length ?? 0) },
    { label: 'Tools', value: String(manifest?.tools.length ?? 0) },
  ];
}

export function buildCodexPluginManageTabs({
  pluginsCount,
  appsCount,
  mcpsCount,
  marketplacesCount,
}: {
  pluginsCount: number;
  appsCount: number;
  mcpsCount: number;
  marketplacesCount?: number;
}): CodexPluginManageTab[] {
  return [
    { id: 'plugins', label: 'Plugins', count: pluginsCount },
    { id: 'apps', label: 'Apps', count: appsCount },
    { id: 'mcps', label: 'MCPs', count: mcpsCount },
    { id: 'marketplace', label: 'Marketplace', count: marketplacesCount ?? 0 },
  ];
}

export function buildCodexManageRows({
  tab,
  installed,
  marketplace,
  connectorRows = [],
}: {
  tab: CodexPluginManageTab['id'];
  installed: PluginItem[];
  marketplace: MarketplacePlugin[];
  connectorRows?: ConnectorSnapshotRow[];
}): CodexManageRow[] {
  if (tab === 'plugins') {
    return buildMarketplaceRows({ installed, marketplace });
  }

  if (tab === 'apps') {
    return connectorRows.filter((row) => row.kind === 'app').map(connectorManageRow);
  }
  if (tab === 'mcps') {
    return connectorRows.filter((row) => row.kind === 'mcp').map(connectorManageRow);
  }
  if (tab === 'marketplace') return [];
  const installedIds = new Set(installed.map((plugin) => plugin.id));
  return [...installedSkillRows(installed), ...marketplaceSkillRows(marketplace, installedIds)];
}

function connectorManageRow(row: ConnectorSnapshotRow): CodexManageRow {
  if (row.kind === 'hook') throw new TypeError('Hook rows do not belong in App or MCP tabs.');
  const kindLabel = row.kind === 'mcp' ? 'MCP server' : 'App';
  return {
    ...row,
    kind: row.kind,
    title: row.pluginId,
    icon: {
      kind: 'connector',
      label: 'Plugin connector',
      initials: 'CN',
      tone: 'gray',
    },
    description: row.statusLabel,
    developer: 'Plugin connector',
    category: kindLabel,
  };
}

export function buildCodexManageItemDetail({
  row,
  installed,
  marketplace,
}: {
  row: CodexManageRow;
  installed: PluginItem[];
  marketplace: MarketplacePlugin[];
}): CodexManageItemDetailView | null {
  if (isCodexConnectorManageRow(row) || row.kind !== 'skill') return null;

  const installedPlugin = installed.find((plugin) => plugin.id === row.pluginId);
  const marketplacePlugin = marketplace.find((plugin) => plugin.id === row.pluginId);
  const parentPluginName = installedPlugin?.name ?? marketplacePlugin?.name ?? row.pluginId;
  const developer =
    installedPlugin != null
      ? developerForInstalled(installedPlugin)
      : (marketplacePlugin?.author ?? row.developer);
  const parentStatus = row.installed ? (row.enabled ? 'Installed' : 'Disabled') : 'Available';
  const kindLabel = 'Skill';
  const statusLabel = !row.installed ? 'Not installed' : !row.enabled ? 'Disabled' : 'Enabled';
  const parentCategory =
    installedPlugin != null
      ? installedPlugin.source === 'local'
        ? 'Local'
        : 'Bundled'
      : categoryLabel(marketplacePlugin?.category);

  return {
    id: row.id,
    pluginId: row.pluginId,
    kind: row.kind,
    title: row.title,
    icon: row.icon,
    description: row.description,
    developer,
    category: kindLabel,
    parentPluginName,
    installed: row.installed,
    enabled: row.enabled,
    statusLabel,
    statusTone: !row.installed ? 'required' : row.enabled ? 'ready' : 'disabled',
    primaryAction: !row.installed ? 'Install' : row.enabled ? 'Open' : 'Enable',
    menuActions: row.installed
      ? ['Open parent plugin', 'Copy link', row.enabled ? 'Disable' : 'Enable', 'Uninstall']
      : ['Open parent plugin', 'Install', 'Copy link'],
    information: [
      { label: 'Type', value: kindLabel },
      { label: 'Parent plugin', value: parentPluginName },
      { label: 'Category', value: parentCategory },
      { label: 'Developer', value: developer },
      { label: 'Status', value: parentStatus },
    ],
    includes: [
      { label: kindLabel, value: row.title },
      { label: 'Parent plugin', value: parentPluginName },
    ],
    setupItems: row.installed
      ? [
          !row.enabled
            ? `Enable ${parentPluginName} to use this ${kindLabel.toLowerCase()}.`
            : `Available to Oria when ${parentPluginName} is enabled.`,
        ]
      : [`Install ${parentPluginName} to use this ${kindLabel.toLowerCase()}.`],
  };
}

export function buildCodexPluginInstallDialog(
  plugin: MarketplacePlugin
): CodexPluginInstallDialogView {
  const includes = marketplaceIncludes(plugin)
    .filter((item) => item.value !== '0')
    .map((item) => item.label);
  const connections = requiredConnections(plugin);

  return {
    id: plugin.id,
    title: `Install ${plugin.name}`,
    pluginName: plugin.name,
    developerLine: `Developed by ${plugin.author}`,
    primaryAction: connections.length > 0 ? 'Finish setup' : 'Install',
    sections: [
      { title: 'About', items: [plugin.description] },
      { title: 'Capabilities', items: plugin.tags.length > 0 ? plugin.tags : ['Tools'] },
      { title: 'Includes', items: includes.length > 0 ? includes : ['Plugin'] },
      {
        title: 'Required apps and extensions',
        items:
          connections.length > 0
            ? connections.map((connection) => connection.label)
            : ['No connection required'],
      },
    ],
    requiredConnections: connections,
    personalizationToggle:
      connections.length > 0
        ? { label: `Allow ${plugin.name} to personalize Oria`, defaultEnabled: true }
        : null,
  };
}

export function buildCodexCreationPrompt(kind: CodexCreationKind): string {
  if (kind === 'plugin') {
    return [
      'Create a plugin for my tools, docs, and ways of working.',
      'Ask me what workflow I want to support, then propose the plugin manifest, included skills, required apps, and setup steps before writing files.',
    ].join('\n\n');
  }

  return [
    'Create a skill for Oria.',
    'Ask me what repeatable workflow this skill should cover, then draft the SKILL.md structure, examples, and verification steps before writing files.',
  ].join('\n\n');
}

export function buildCodexTryInChatPrompt(plugin: {
  id: string;
  title: string;
  defaultPrompt?: string | null;
}): string {
  const mention = `@${plugin.title}`;
  const defaultPrompt = plugin.defaultPrompt?.trim();
  return defaultPrompt ? `${mention} ${defaultPrompt}` : mention;
}
