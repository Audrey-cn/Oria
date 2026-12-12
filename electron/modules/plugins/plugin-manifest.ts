import { existsSync, readFileSync, readdirSync } from 'fs';
import { basename, join, relative } from 'path';
import { normalizeId } from './plugin-paths';
import type {
  DefaultPromptItem,
  PluginCapability,
  PluginCategory,
  PluginItem,
  PluginToolContract,
  SkillDefinition,
} from './types';

// ─── Manifest Reading ───

export function readStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const record = item as Record<string, unknown>;
          return typeof record.name === 'string'
            ? record.name
            : typeof record.id === 'string'
              ? record.id
              : undefined;
        }
        return undefined;
      })
      .filter((item): item is string => Boolean(item?.trim()));
  }

  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>);
  }

  return [];
}

export function parseYamlFrontmatter(text: string): {
  frontmatter: Record<string, string>;
  body: string;
} {
  const frontmatter: Record<string, string> = {};
  const match = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  if (!match) return { frontmatter, body: text };

  const raw = match[1];
  for (const line of raw.split('\n')) {
    const sep = line.indexOf(':');
    if (sep === -1) continue;
    const key = line.slice(0, sep).trim();
    const value = line
      .slice(sep + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (key) frontmatter[key] = value;
  }

  return { frontmatter, body: text.slice(match[0].length) };
}

export function pluginManifestCandidates(pluginPath: string): string[] {
  return [join(pluginPath, '.codex-plugin', 'plugin.json'), join(pluginPath, 'plugin.json')];
}

export function findPluginManifestPath(pluginPath: string): string | undefined {
  return pluginManifestCandidates(pluginPath).find((candidate) => existsSync(candidate));
}

export function readRawPluginManifest(pluginPath: string): Record<string, unknown> | null {
  const manifestPath = findPluginManifestPath(pluginPath);
  if (!manifestPath) return null;
  return JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
}

export function readManifestString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readToolContracts(value: unknown): PluginToolContract[] {
  if (!Array.isArray(value)) {
    return readStringArray(value).map((name) => ({ name }));
  }
  return value.flatMap((item): PluginToolContract[] => {
    if (typeof item === 'string' && item.trim()) return [{ name: item.trim() }];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const name = readManifestString(record.name) ?? readManifestString(record.id);
    if (!name) return [];
    const description = readManifestString(record.description);
    const inputSchema =
      record.inputSchema &&
      typeof record.inputSchema === 'object' &&
      !Array.isArray(record.inputSchema)
        ? (record.inputSchema as PluginToolContract['inputSchema'])
        : undefined;
    return [
      { name, ...(description ? { description } : {}), ...(inputSchema ? { inputSchema } : {}) },
    ];
  });
}

function isPluginCategory(value: unknown): value is PluginCategory {
  return (
    value === 'browser' ||
    value === 'editor' ||
    value === 'terminal' ||
    value === 'code-quality' ||
    value === 'data' ||
    value === 'automation' ||
    value === 'communication' ||
    value === 'productivity'
  );
}

export function readLocalPluginMetadata(pluginPath: string): {
  id: string;
  name: string;
  description: string;
  version?: string;
  category?: PluginCategory;
} {
  const raw = readRawPluginManifest(pluginPath);
  const iface = raw?.interface as Record<string, unknown> | undefined;
  const manifestName = readManifestString(raw?.name);
  const displayName = readManifestString(iface?.displayName);
  const id = normalizeId(manifestName || basename(pluginPath));
  const name = displayName || manifestName || basename(pluginPath);
  const description =
    readManifestString(iface?.shortDescription) ||
    readManifestString(iface?.longDescription) ||
    readManifestString(raw?.description) ||
    'Local plugin package.';
  const category = isPluginCategory(iface?.category) ? iface.category : undefined;

  return {
    id,
    name,
    description,
    version: readManifestString(raw?.version),
    category,
  };
}

function readSkills(pluginPath: string, skillsPath: string | undefined): SkillDefinition[] {
  if (!skillsPath) return [];
  const skillsDir = join(pluginPath, skillsPath);
  if (!existsSync(skillsDir)) return [];

  const skills: SkillDefinition[] = [];
  try {
    const entries = readdirSync(skillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillDir = join(skillsDir, entry.name);
      const skillMdPath = join(skillDir, 'SKILL.md');
      if (!existsSync(skillMdPath)) continue;

      const content = readFileSync(skillMdPath, 'utf-8');
      const { frontmatter } = parseYamlFrontmatter(content);
      skills.push({
        name: frontmatter.name || entry.name,
        description: frontmatter.description || '',
        directory: relative(pluginPath, skillDir),
      });
    }
  } catch {
    // Skills directory not readable; continue without skills
  }

  return skills;
}

export function readPluginManifest(
  pluginPath?: string
): Pick<PluginItem, 'manifest' | 'manifestError'> {
  if (!pluginPath) return {};
  if (!existsSync(pluginPath)) return { manifestError: 'Plugin path does not exist.' };

  const manifestPath = findPluginManifestPath(pluginPath);
  if (!manifestPath) return { manifestError: 'No .codex-plugin/plugin.json manifest found.' };

  try {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
    const iface = raw.interface as Record<string, unknown> | undefined;

    function readPrompt(rawPrompt: unknown): DefaultPromptItem[] {
      if (!Array.isArray(rawPrompt)) return [];
      return rawPrompt
        .filter(
          (item): item is Record<string, unknown> => item !== null && typeof item === 'object'
        )
        .map((item) => ({
          title: typeof item.title === 'string' ? item.title : '',
          description: typeof item.description === 'string' ? item.description : '',
        }))
        .filter((p) => p.title || p.description);
    }

    const skillsPath = typeof raw.skills === 'string' ? raw.skills : undefined;
    const parsedSkills = readSkills(pluginPath, skillsPath);
    const toolContracts = readToolContracts(raw.tools);

    return {
      manifest: {
        name: typeof raw.name === 'string' ? raw.name : undefined,
        version: typeof raw.version === 'string' ? raw.version : undefined,
        displayName: iface && typeof iface.displayName === 'string' ? iface.displayName : undefined,
        shortDescription:
          iface && typeof iface.shortDescription === 'string' ? iface.shortDescription : undefined,
        longDescription:
          iface && typeof iface.longDescription === 'string' ? iface.longDescription : undefined,
        capabilities:
          iface && Array.isArray(iface.capabilities)
            ? iface.capabilities.filter(
                (c): c is PluginCapability => c === 'Interactive' || c === 'Read' || c === 'Write'
              )
            : [],
        category: isPluginCategory(iface?.category) ? iface.category : undefined,
        brandColor: iface && typeof iface.brandColor === 'string' ? iface.brandColor : undefined,
        defaultPrompt: iface ? readPrompt(iface.defaultPrompt) : [],
        permissions: readStringArray(raw.permissions),
        tools: toolContracts.map((tool) => tool.name),
        toolContracts,
        skills: parsedSkills,
        commands: readStringArray(raw.commands),
      },
    };
  } catch (error) {
    return {
      manifestError: error instanceof Error ? error.message : 'Failed to read plugin manifest.',
    };
  }
}

// ─── Plugin Enrichment ───

export function enrichPlugin(plugin: PluginItem): PluginItem {
  const manifestDetails = readPluginManifest(plugin.path);
  const missingPackage = plugin.source === 'local' && !plugin.path;
  return {
    ...plugin,
    status: missingPackage || (plugin.path && !existsSync(plugin.path)) ? 'missing' : plugin.status,
    manifestError: missingPackage
      ? 'Installed plugin package is missing. Reinstall it from a local package or marketplace source.'
      : plugin.manifestError,
    ...manifestDetails,
  };
}
