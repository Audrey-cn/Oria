import type {
  BuiltinPluginInfo,
  MarketplacePlugin,
  PluginItem,
} from '../../../../../features/plugin-management';
import { resolveBrandIconKey } from '../../../../../shared/ui/BrandServiceIcons';
import type {
  CodexPluginCardView,
  CodexPluginIconBrand,
  CodexPluginIconTone,
  CodexPluginIconView,
  CodexPluginSource,
  PluginCatalogState,
} from '../plugin-page-types';

export function normalizePluginId(id: string) {
  return id.trim().toLowerCase();
}

export function categoryLabel(category?: string) {
  if (!category) return 'Plugin';
  return category
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function developerForInstalled(plugin: PluginItem) {
  return plugin.source === 'bundled-reference' ? 'OpenAI' : 'Local';
}

function initialsFor(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  const compact = name.replace(/[^a-z0-9]/gi, '');
  return (compact.slice(0, 2) || 'PL').toUpperCase();
}

function iconToneFor(id: string, category?: string): CodexPluginIconTone {
  const value = `${normalizePluginId(id)} ${category?.toLowerCase() ?? ''}`;
  if (value.includes('browser') || value.includes('computer') || value.includes('automation')) {
    return 'blue';
  }
  if (value.includes('mcp') || value.includes('data')) return 'green';
  if (value.includes('skill') || value.includes('docs')) return 'purple';
  if (value.includes('terminal') || value.includes('shell')) return 'orange';
  return 'gray';
}

function brandFor(id: string, name: string, category?: string): CodexPluginIconBrand | undefined {
  const exactBrand = resolveBrandIconKey(id) ?? resolveBrandIconKey(name);
  if (exactBrand) return exactBrand;

  const value = `${normalizePluginId(id)} ${normalizePluginId(name)} ${
    category?.toLowerCase() ?? ''
  }`;
  if (value.includes('computer-use') || value.includes('computer use')) return 'computer-use';
  if (value.includes('chrome') || value.includes('puppeteer')) return 'chrome';
  if (value.includes('browser') || value.includes('playwright')) return 'browser';
  if (value.includes('github')) return 'github';
  if (value.includes('slack')) return 'slack';
  if (value.includes('notion')) return 'notion';
  if (value.includes('vscode') || value.includes('vs code')) return 'vscode';
  if (value.includes('terminal') || value.includes('shell')) return 'terminal';
  if (value.includes('database') || value.includes('sqlite') || value.includes('data-query')) {
    return 'database';
  }
  if (value.includes('docker')) return 'docker';
  if (value.includes('csv')) return 'csv';
  if (value.includes('jest') || value.includes('eslint') || value.includes('testing')) {
    return 'testing';
  }
  if (value.includes('latex')) return 'latex';
  return undefined;
}

export function buildPluginIcon(input: {
  id: string;
  name: string;
  category?: string;
  sourceKind: CodexPluginSource['kind'];
}): CodexPluginIconView {
  const id = normalizePluginId(input.id);
  const knownAppIds = new Set(['browser', 'preview-files', 'computer-use']);
  const brand = brandFor(input.id, input.name, input.category);

  return {
    kind:
      input.sourceKind === 'marketplace'
        ? 'connector'
        : knownAppIds.has(id) || brand != null
          ? 'known-app'
          : 'plugin',
    label: input.name,
    initials: initialsFor(input.name),
    tone: iconToneFor(input.id, input.category),
    brand,
  };
}

export const BUILTIN_DESC_I18N: Record<string, string> = {
  'cua-driver': 'builtinDescCuaDriver',
  'playwright-browser': 'builtinDescPlaywright',
  superpowers: 'builtinDescSuperpowers',
  visualize: 'builtinDescVisualize',
  chrome: 'builtinDescChrome',
  browser: 'builtinDescBrowser',
  excalidraw: 'builtinDescExcalidraw',
  'github-code-review': 'builtinDescGithubCodeReview',
  'skills-collection': 'builtinDescClaudeCodeSkills',
};

export function resolvePluginToggleAction(
  card: Pick<CodexPluginCardView, 'enabled'>
): 'Enable' | 'Disable' {
  return card.enabled ? 'Disable' : 'Enable';
}

export function resolvePluginCatalogState(
  card: Pick<CodexPluginCardView, 'installed' | 'enabled' | 'runtimeHealth'>
): PluginCatalogState {
  if (!card.installed) return 'listing';
  if (!card.enabled) return 'disabled';
  const health = card.runtimeHealth;
  if (health?.status === 'external') return 'external';
  if (
    health?.permissionStatus === 'required' ||
    health?.permissionStatus === 'unknown' ||
    health?.accessibility === false ||
    health?.screenRecording === false
  ) {
    return 'needs-setup';
  }
  if (health?.status === 'ready') return 'ready';
  if (health?.status === 'error' || health?.status === 'missing') return 'offline';
  if (health?.status === 'connecting') return 'connecting';
  if (health?.status === 'degraded') return 'connected';
  return 'installed';
}

export function buildCodexPluginDiscoverCards({
  builtin,
  installed,
  marketplace,
  query,
  builtinLabels,
}: {
  builtin: BuiltinPluginInfo[];
  installed: PluginItem[];
  marketplace: MarketplacePlugin[];
  query: string;
  builtinLabels?: Record<string, string>;
}): CodexPluginCardView[] {
  const normalizedQuery = query.trim().toLowerCase();
  const matchesQuery = (parts: Array<string | null | undefined>) =>
    normalizedQuery.length === 0 ||
    parts.some((part) => part?.toLowerCase().includes(normalizedQuery));
  const installedIds = new Set(installed.map((plugin) => plugin.id));
  const marketplaceUpdates = new Map(
    marketplace.map((plugin) => [`${plugin.sourceId ?? ''}:${plugin.id}`, plugin])
  );

  const builtinCards = builtin
    .filter((plugin) =>
      matchesQuery([
        plugin.id,
        plugin.name,
        plugin.description,
        plugin.kind,
        plugin.repository,
        plugin.homepage,
      ])
    )
    .map((plugin) => buildBuiltinPluginCard(plugin, builtinLabels));
  const installedCards = installed
    .filter((plugin) =>
      matchesQuery([plugin.id, plugin.name, plugin.description, plugin.source, plugin.version])
    )
    .map((plugin): CodexPluginCardView => {
      const card = buildCodexPluginCard({ kind: 'installed', plugin });
      if (!plugin.marketplaceSourceId) return card;
      const available = marketplaceUpdates.get(`${plugin.marketplaceSourceId}:${plugin.id}`);
      if (!available || available.version === plugin.version) return card;
      return {
        ...card,
        primaryAction: 'Update',
        menuActions: ['Update', ...card.menuActions],
        updateAvailable: true,
      };
    });
  const marketplaceCards = marketplace
    .filter((plugin) => !installedIds.has(plugin.id))
    .filter((plugin) =>
      matchesQuery([
        plugin.id,
        plugin.name,
        plugin.description,
        plugin.category,
        plugin.author,
        plugin.sourceId,
        plugin.sourceName,
        ...plugin.tags,
      ])
    )
    .map((plugin) => buildCodexPluginCard({ kind: 'marketplace', plugin }));

  return [...builtinCards, ...installedCards, ...marketplaceCards];
}

export function buildCodexPluginCard(source: CodexPluginSource): CodexPluginCardView {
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
      category: plugin.source === 'local' ? 'Local' : 'Bundled',
      statusLabel: plugin.enabled ? 'Enabled' : 'Disabled',
      primaryAction: plugin.enabled ? 'Try in chat' : 'Enable',
      menuActions: [
        'Try it now',
        'Share',
        'Copy link',
        'Edit',
        plugin.enabled ? 'Disable' : 'Enable',
        'Uninstall',
      ],
      installed: true,
      enabled: plugin.enabled,
      catalogState: resolvePluginCatalogState({ installed: true, enabled: plugin.enabled }),
    };
  }

  const { plugin } = source;
  const needsAdapter =
    !plugin.installed &&
    (plugin.compatibility === 'needs-adapter' || plugin.installation === 'NOT_AVAILABLE');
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
    category: categoryLabel(plugin.category),
    statusLabel: plugin.installed ? 'Installed' : needsAdapter ? 'Needs adapter' : 'Available',
    primaryAction: plugin.installed ? 'Try in chat' : needsAdapter ? 'Needs adapter' : 'Install',
    menuActions: ['Share', 'Copy link'],
    installed: plugin.installed,
    enabled: plugin.installed,
    catalogState: resolvePluginCatalogState({
      installed: plugin.installed,
      enabled: plugin.installed,
    }),
  };
}

export function buildBuiltinPluginCard(
  bp: BuiltinPluginInfo,
  labels?: Record<string, string>
): CodexPluginCardView {
  const isInstalled = bp.installed;
  const updateAvailable = bp.updateAvailable === true && bp.updatePolicy !== 'application';
  const tone: 'blue' | 'green' | 'purple' | 'orange' | 'gray' =
    bp.id === 'visualize'
      ? 'green'
      : bp.id === 'chrome'
        ? 'orange'
        : bp.id === 'browser'
          ? 'purple'
          : bp.id === 'excalidraw'
            ? 'green'
            : bp.id === 'github-code-review'
              ? 'blue'
              : bp.id === 'skills-collection'
                ? 'purple'
                : bp.kind === 'tool-group'
                  ? 'blue'
                  : 'purple';

  return {
    id: `builtin:${bp.id}`,
    title: bp.name,
    icon: {
      kind: 'known-app',
      label: bp.name,
      initials: initialsFor(bp.name),
      tone,
      brand: brandFor(bp.id, bp.name),
    },
    description:
      (labels && BUILTIN_DESC_I18N[bp.id] && labels[BUILTIN_DESC_I18N[bp.id]]) || bp.description,
    developer: 'Built-in',
    category:
      bp.kind === 'tool-group'
        ? 'Tool Group'
        : bp.kind === 'external-mcp'
          ? 'MCP Tool'
          : 'Skills Package',
    statusLabel: !isInstalled ? 'Not installed' : bp.enabled ? 'Enabled' : 'Disabled',
    primaryAction: !isInstalled ? 'Install' : bp.enabled ? 'Disable' : 'Enable',
    menuActions: [
      ...(bp.repository ? ['GitHub'] : []),
      ...(updateAvailable && bp.installed ? ['Update'] : []),
      ...(bp.canInstallManaged && bp.installed ? ['Install managed'] : []),
      ...(bp.canRepair && bp.installed ? ['Repair'] : []),
      ...(bp.canRepairIntegration && bp.installed ? ['Repair integration'] : []),
      ...(bp.installed ? [bp.enabled ? 'Disable' : 'Enable'] : []),
      ...(bp.canUninstall ? ['Uninstall'] : []),
    ],
    installed: isInstalled,
    enabled: bp.enabled,
    catalogState: resolvePluginCatalogState({
      installed: isInstalled,
      enabled: bp.enabled,
      runtimeHealth: bp.runtimeHealth,
    }),
    updateAvailable: updateAvailable && bp.installed,
    repairAvailable: bp.canRepair === true && bp.installed,
    repairIntegrationAvailable: bp.canRepairIntegration === true && bp.installed,
    managedInstallAvailable: bp.canInstallManaged === true && bp.installed,
    updatePolicy: bp.updatePolicy,
    approvedVersion: bp.approvedVersion,
    releaseChannel: bp.releaseChannel,
    runtimeHealth: bp.runtimeHealth,
  };
}
