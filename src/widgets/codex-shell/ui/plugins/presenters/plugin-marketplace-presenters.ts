import type { MarketplacePlugin, PluginItem } from '../../../../../features/plugin-management';
import type {
  CodexAddMarketplaceDialogView,
  CodexBrowseFilterOption,
  CodexMarketplaceRow,
  CodexMarketplaceFilterOption,
  CodexPluginCardView,
  CodexPluginHeroSlideView,
  CodexSkillEntryView,
  CodexSkillGroupView,
} from '../plugin-page-types';
import {
  buildPluginIcon,
  categoryLabel,
  developerForInstalled,
  normalizePluginId,
} from './plugin-card-presenters';

export function installedIncludes(plugin: PluginItem) {
  const manifest = plugin.manifest;
  return [
    { label: 'Skills', value: String(manifest?.skills.length ?? 0) },
    { label: 'Tools', value: String(manifest?.tools.length ?? 0) },
  ];
}

export function marketplaceIncludes(plugin: MarketplacePlugin) {
  return [
    { label: 'Skills', value: String(plugin.skills?.length ?? 0) },
    { label: 'Tools', value: String(plugin.tools?.length ?? 0) },
  ];
}

export function buildMarketplaceRows({
  installed,
  marketplace,
}: {
  installed: PluginItem[];
  marketplace: MarketplacePlugin[];
}): CodexMarketplaceRow[] {
  const installedRows = installed.map((plugin) => ({
    id: plugin.id,
    pluginId: plugin.id,
    kind: 'plugin' as const,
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
    installed: true,
    enabled: plugin.enabled,
    actionLabel: 'Remove' as const,
  }));

  const installedIds = new Set(installed.map((plugin) => plugin.id));
  const marketplaceRows = marketplace
    .filter((plugin) => !installedIds.has(plugin.id))
    .map((plugin) => ({
      id: plugin.id,
      pluginId: plugin.id,
      kind: 'plugin' as const,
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
      installed: false,
      enabled: false,
      actionLabel: 'Install' as const,
    }));

  return [...installedRows, ...marketplaceRows];
}

export function installedAppRows(_installed: PluginItem[]): CodexMarketplaceRow[] {
  return [];
}

export function marketplaceAppRows(
  _marketplace: MarketplacePlugin[],
  _installedIds: Set<string>
): CodexMarketplaceRow[] {
  return [];
}

export function installedMcpRows(_installed: PluginItem[]): CodexMarketplaceRow[] {
  return [];
}

export function marketplaceMcpRows(
  _marketplace: MarketplacePlugin[],
  _installedIds: Set<string>
): CodexMarketplaceRow[] {
  return [];
}

export function installedSkillRows(installed: PluginItem[]): CodexMarketplaceRow[] {
  return installed.flatMap((plugin) =>
    (plugin.manifest?.skills ?? []).map((skill) => ({
      id: `${plugin.id}:skill:${normalizePluginId(skill.name)}`,
      pluginId: plugin.id,
      kind: 'skill' as const,
      title: skill.name,
      icon: buildPluginIcon({
        id: skill.name,
        name: skill.name,
        category: 'skill',
        sourceKind: 'installed',
      }),
      description: skill.description || `${plugin.name} skill`,
      developer: developerForInstalled(plugin),
      category: 'Skill',
      installed: true,
      enabled: plugin.enabled,
      actionLabel: 'Open' as const,
    }))
  );
}

export function marketplaceSkillRows(
  marketplace: MarketplacePlugin[],
  installedIds: Set<string>
): CodexMarketplaceRow[] {
  return marketplace
    .filter((plugin) => !installedIds.has(plugin.id))
    .filter((plugin) => plugin.tags.includes('skill'))
    .map((plugin) => ({
      id: `${plugin.id}:skill:${normalizePluginId(plugin.name)}`,
      pluginId: plugin.id,
      kind: 'skill' as const,
      title: plugin.name,
      icon: buildPluginIcon({
        id: plugin.id,
        name: plugin.name,
        category: 'skill',
        sourceKind: 'marketplace',
      }),
      description: `${plugin.description} Includes a skill.`,
      developer: plugin.author,
      category: categoryLabel(plugin.category),
      installed: false,
      enabled: false,
      actionLabel: 'Install' as const,
    }));
}

export function buildMarketplaceFilterOptions(
  rows: CodexMarketplaceRow[]
): CodexMarketplaceFilterOption[] {
  const marketplaceRows = rows.filter((row) => !row.installed);
  const counts = new Map<string, number>();
  for (const row of marketplaceRows) {
    counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
  }

  return [
    { id: 'all', label: 'All', count: marketplaceRows.length },
    ...Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, count]) => ({
        id: label.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        label,
        count,
      })),
  ];
}

export function filterMarketplaceRows(
  rows: CodexMarketplaceRow[],
  filter: { categoryId: string; query: string }
): CodexMarketplaceRow[] {
  const normalizedQuery = filter.query.trim().toLowerCase();
  return rows
    .filter((row) => !row.installed)
    .filter((row) => {
      const categoryId = row.category.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      return filter.categoryId === 'all' || categoryId === filter.categoryId;
    })
    .filter((row) => {
      if (!normalizedQuery) return true;
      return [row.title, row.description, row.developer, row.category].some((part) =>
        part.toLowerCase().includes(normalizedQuery)
      );
    });
}

export function buildCodexBrowseMarketplaceOptions(
  cards: CodexPluginCardView[]
): CodexBrowseFilterOption[] {
  return [
    {
      id: 'all',
      label: 'All sources',
      count: cards.length,
    },
  ];
}

export function buildCodexBrowseCategoryOptions(
  cards: CodexPluginCardView[]
): CodexBrowseFilterOption[] {
  const counts = new Map<string, number>();
  for (const card of cards) {
    counts.set(card.category, (counts.get(card.category) ?? 0) + 1);
  }

  return [
    { id: 'all', label: 'All' },
    ...Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, count]) => ({
        id: label.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        label,
        count,
      })),
  ];
}

export function filterCodexBrowseCards(
  cards: CodexPluginCardView[],
  filter: { categoryId: string }
): CodexPluginCardView[] {
  if (filter.categoryId === 'all') return cards;
  return cards.filter((card) => {
    const categoryId = card.category.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    return categoryId === filter.categoryId;
  });
}

export function buildCodexPluginHeroSlides(
  cards: CodexPluginCardView[]
): CodexPluginHeroSlideView[] {
  return [
    { kind: 'create-plugin', id: 'create-plugin' },
    ...cards.slice(0, 4).map((plugin) => ({
      kind: 'plugin' as const,
      id: plugin.id,
      plugin,
    })),
  ];
}

export function buildCodexSkillGroups(skills: CodexSkillEntryView[]): CodexSkillGroupView[] {
  return [
    {
      id: 'installed',
      title: 'Installed',
      skills,
    },
    {
      id: 'recommended',
      title: 'Recommended',
      skills: [],
    },
  ];
}

export function buildCodexAddMarketplaceDialog(): CodexAddMarketplaceDialogView {
  return {
    title: 'Add marketplace',
    subtitle: 'Add a plugin marketplace from a GitHub repo, Git URL, or local folder',
    fields: [
      {
        id: 'source',
        label: 'Source',
        placeholder: 'openai/plugins or git@github.com:org/repo.git',
        required: true,
        multiline: false,
      },
      {
        id: 'refName',
        label: 'Git ref',
        placeholder: 'main',
        required: false,
        multiline: false,
      },
      {
        id: 'sparsePaths',
        label: 'Sparse paths',
        placeholder: 'plugins/codex',
        required: false,
        multiline: true,
      },
    ],
    cancelLabel: 'Cancel',
    submitLabel: 'Add marketplace',
    sourceRequiredMessage: 'Enter a marketplace source',
  };
}
