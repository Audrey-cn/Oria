import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'path';
import {
  codexPluginCacheRoot,
  discoverCodexBundledSources,
  gitClonePathForSource,
  normalizeId,
  sourceToLocalPath,
} from './plugin-paths';
import {
  findPluginManifestPath,
  readLocalPluginMetadata,
  readPluginManifest,
  readRawPluginManifest,
} from './plugin-manifest';
import type { MarketplaceSource, PluginCategory, PluginCompatibility } from './types';

// ─── Marketplace Entry type ───

export interface MarketplacePluginEntry {
  id: string;
  name: string;
  description: string;
  category: PluginCategory;
  version: string;
  author: string;
  installation: 'AVAILABLE' | 'ON_REQUEST' | 'NOT_AVAILABLE';
  authentication: 'NONE' | 'ON_INSTALL' | 'ON_USE';
  downloads: number;
  rating: number;
  tags: string[];
  sourceId?: string;
  sourceName?: string;
  tools?: string[];
  skills?: string[];
  commands?: string[];
  compatibility: PluginCompatibility;
  unsupportedCapabilities?: string[];
}

// ─── Marketplace Source Helpers ───

export function marketplaceSourceName(source: string): string {
  const trimmed = source.trim();
  const withoutProtocol = trimmed.replace(/^https?:\/\//, '').replace(/\.git$/, '');
  const parts = withoutProtocol.split(/[/:]/).filter(Boolean);
  return parts.slice(-2).join('/') || trimmed;
}

export function isGitMarketplaceSource(source: string): boolean {
  const trimmed = source.trim();
  // A folder selected by the operating system is local, even when named *.git.
  if (isAbsolute(trimmed)) return false;
  return (
    trimmed.startsWith('git+') ||
    trimmed.startsWith('git@') ||
    trimmed.endsWith('.git') ||
    /^https?:\/\/(www\.)?github\.com\/[^/]+\/[^/]+/i.test(trimmed) ||
    /^https?:\/\/.*\.git(?:[#?].*)?$/i.test(trimmed)
  );
}

export function normalizeGitSourceUrl(source: string): string {
  const trimmed = source.trim();
  return trimmed.startsWith('git+') ? trimmed.slice(4) : trimmed;
}

export function marketplaceSourceKind(source: string): MarketplaceSource['kind'] {
  if (isGitMarketplaceSource(source)) return 'git';
  return sourceToLocalPath(source) ? 'local' : 'git';
}

export function marketplaceSourceLocalPath(source: MarketplaceSource): string | null {
  if (source.kind === 'git') return source.localPath ?? gitClonePathForSource(source.id);
  return sourceToLocalPath(source.source);
}

// ─── Marketplace Source Normalization ───

export function normalizeMarketplaceSources(value: unknown): MarketplaceSource[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
    .map((item): MarketplaceSource | null => {
      const source = typeof item.source === 'string' ? item.source.trim() : '';
      const id = typeof item.id === 'string' ? normalizeId(item.id) : normalizeId(source);
      if (!id || !source) return null;
      return {
        id,
        name:
          typeof item.name === 'string' && item.name.trim()
            ? item.name.trim()
            : marketplaceSourceName(source),
        source,
        kind:
          item.kind === 'builtin' ||
          item.kind === 'codex-bundled' ||
          item.kind === 'local' ||
          item.kind === 'git'
            ? item.kind
            : marketplaceSourceKind(source),
        refName:
          typeof item.refName === 'string' && item.refName.trim() ? item.refName.trim() : undefined,
        sparsePaths:
          typeof item.sparsePaths === 'string' && item.sparsePaths.trim()
            ? item.sparsePaths.trim()
            : undefined,
        localPath:
          typeof item.localPath === 'string' && item.localPath.trim()
            ? item.localPath.trim()
            : undefined,
        pluginCount: typeof item.pluginCount === 'number' ? item.pluginCount : 0,
        canUpgrade: typeof item.canUpgrade === 'boolean' ? item.canUpgrade : false,
        canRemove: typeof item.canRemove === 'boolean' ? item.canRemove : true,
        addedAt: typeof item.addedAt === 'string' ? item.addedAt : undefined,
        lastRefreshAt: typeof item.lastRefreshAt === 'string' ? item.lastRefreshAt : undefined,
        lastCommit: typeof item.lastCommit === 'string' ? item.lastCommit : undefined,
        remoteCommit: typeof item.remoteCommit === 'string' ? item.remoteCommit : undefined,
        error: typeof item.error === 'string' ? item.error : undefined,
      } satisfies MarketplaceSource;
    })
    .filter((item): item is MarketplaceSource => item !== null);
}

// ─── Marketplace Scanning ───

function pathWithin(root: string, candidate: string): boolean {
  const lexicalRelative = relative(resolve(root), resolve(candidate));
  if (
    lexicalRelative === '..' ||
    lexicalRelative.startsWith(`..${sep}`) ||
    isAbsolute(lexicalRelative)
  ) {
    return false;
  }
  try {
    const canonicalRelative = relative(realpathSync(root), realpathSync(candidate));
    return !(
      canonicalRelative === '..' ||
      canonicalRelative.startsWith(`..${sep}`) ||
      isAbsolute(canonicalRelative)
    );
  } catch {
    return false;
  }
}

function declaredMarketplacePluginRoots(localPath: string): string[] {
  const marketplacePath = join(localPath, '.agents', 'plugins', 'marketplace.json');
  if (!existsSync(marketplacePath) || statSync(marketplacePath).size > 1_000_000) return [];
  try {
    const parsed = JSON.parse(readFileSync(marketplacePath, 'utf8')) as Record<string, unknown>;
    if (!Array.isArray(parsed.plugins) || parsed.plugins.length > 1_000) return [];
    return parsed.plugins.flatMap((entry): string[] => {
      if (!entry || typeof entry !== 'object') return [];
      const source = (entry as Record<string, unknown>).source;
      if (!source || typeof source !== 'object') return [];
      const sourceRecord = source as Record<string, unknown>;
      if (sourceRecord.source !== 'local' || typeof sourceRecord.path !== 'string') return [];
      const candidate = resolve(localPath, sourceRecord.path);
      if (!pathWithin(localPath, candidate) || !findPluginManifestPath(candidate)) return [];
      return [candidate];
    });
  } catch {
    return [];
  }
}

export function readPluginCompatibility(pluginRoot: string): {
  compatibility: PluginCompatibility;
  unsupportedCapabilities: string[];
} {
  try {
    const raw = readRawPluginManifest(pluginRoot);
    if (!raw) return { compatibility: 'needs-adapter', unsupportedCapabilities: ['manifest'] };
    const supportedTopLevelFields = new Set([
      '$schema',
      'name',
      'version',
      'description',
      'author',
      'homepage',
      'repository',
      'license',
      'keywords',
      'interface',
      'permissions',
      'tools',
      'skills',
      'bundledContentVariant',
    ]);
    const knownUnsupportedExecutionFields = new Set([
      'agents',
      'apps',
      'browserExtensions',
      'commands',
      'hooks',
      'mcpServers',
    ]);
    const emptyDeclarationFields = new Set(['apps', 'commands', 'hooks', 'mcpServers']);
    const unsupportedCapabilities = Object.keys(raw).flatMap((field) => {
      if (supportedTopLevelFields.has(field)) return [];
      if (
        emptyDeclarationFields.has(field) &&
        ((Array.isArray(raw[field]) && raw[field].length === 0) ||
          (raw[field] !== null &&
            typeof raw[field] === 'object' &&
            !Array.isArray(raw[field]) &&
            Object.keys(raw[field]).length === 0))
      ) {
        return [];
      }
      return [knownUnsupportedExecutionFields.has(field) ? field : `unknown:${field}`];
    });
    return {
      compatibility: unsupportedCapabilities.length > 0 ? 'needs-adapter' : 'supported',
      unsupportedCapabilities,
    };
  } catch {
    return { compatibility: 'needs-adapter', unsupportedCapabilities: ['manifest'] };
  }
}

export function manifestAuthor(raw: Record<string, unknown> | null): string {
  const author = raw?.author;
  if (author && typeof author === 'object') {
    const name = (author as Record<string, unknown>).name;
    if (typeof name === 'string' && name.trim()) return name.trim();
  }
  if (typeof author === 'string' && author.trim()) return author.trim();
  const iface = raw?.interface as Record<string, unknown> | undefined;
  if (typeof iface?.developerName === 'string' && iface.developerName.trim()) {
    return iface.developerName.trim();
  }
  return 'OpenAI';
}

export function mapCodexCategory(pluginId: string, category?: PluginCategory): PluginCategory {
  if (category) return category;
  if (pluginId === 'browser' || pluginId === 'chrome') return 'browser';
  if (pluginId === 'computer-use') return 'automation';
  if (pluginId === 'latex') return 'productivity';
  return 'productivity';
}

export function listLocalMarketplacePluginRoots(source: MarketplaceSource): string[] {
  const localPath = marketplaceSourceLocalPath(source);
  if (!localPath || !existsSync(localPath)) return [];

  const roots: string[] = [];
  try {
    if (statSync(localPath).isDirectory()) {
      roots.push(...declaredMarketplacePluginRoots(localPath));
      if (findPluginManifestPath(localPath)) {
        roots.push(localPath);
      } else {
        const children = readdirSync(localPath, { withFileTypes: true });
        for (const child of children) {
          if (!child.isDirectory()) continue;
          const childRoot = join(localPath, child.name);
          if (findPluginManifestPath(childRoot)) roots.push(childRoot);
        }
      }
    }
  } catch {
    return [];
  }

  return Array.from(new Set(roots));
}

export function scanLocalMarketplaceSource(source: MarketplaceSource): MarketplacePluginEntry[] {
  const roots = listLocalMarketplacePluginRoots(source);
  return roots
    .map((root): MarketplacePluginEntry | null => {
      try {
        const metadata = readLocalPluginMetadata(root);
        if (!metadata.id) return null;
        const manifest = readPluginManifest(root).manifest;
        const compatibility = readPluginCompatibility(root);
        return {
          id: metadata.id,
          name: metadata.name,
          description: metadata.description,
          category: metadata.category ?? 'productivity',
          version: metadata.version ?? 'local',
          author: source.name,
          installation: compatibility.compatibility === 'supported' ? 'AVAILABLE' : 'NOT_AVAILABLE',
          authentication: 'NONE',
          downloads: 0,
          rating: 0,
          tags: [
            'local',
            source.name,
            ...(compatibility.compatibility === 'needs-adapter' ? ['needs-adapter'] : []),
          ],
          sourceId: source.id,
          sourceName: source.name,
          tools: manifest?.tools ?? [],
          skills: manifest?.skills.map((skill) => skill.name) ?? [],
          commands: manifest?.commands ?? [],
          ...compatibility,
        };
      } catch {
        return null;
      }
    })
    .filter((entry): entry is MarketplacePluginEntry => entry !== null);
}

export function findLocalMarketplacePluginRoot(
  pluginId: string,
  sources: MarketplaceSource[]
): string | undefined {
  const normalized = normalizeId(pluginId);
  // listMarketplace() resolves duplicate ids with last-added source precedence.
  // Search in the same order so the package users install is the package shown.
  for (const source of [...sources].reverse()) {
    for (const root of listLocalMarketplacePluginRoots(source)) {
      try {
        if (readLocalPluginMetadata(root).id === normalized) return root;
      } catch {
        // Ignore unreadable local marketplace entries.
      }
    }
  }
  return undefined;
}

export function codexCachedPluginRoots(): string[] {
  const cacheRoot = codexPluginCacheRoot();
  if (!existsSync(cacheRoot)) return [];

  const roots: string[] = [];
  try {
    for (const namespace of readdirSync(cacheRoot, { withFileTypes: true })) {
      if (!namespace.isDirectory()) continue;
      const namespaceRoot = join(cacheRoot, namespace.name);
      for (const plugin of readdirSync(namespaceRoot, { withFileTypes: true })) {
        if (!plugin.isDirectory()) continue;
        const pluginRoot = join(namespaceRoot, plugin.name);
        const versions = readdirSync(pluginRoot, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(pluginRoot, entry.name))
          .filter((root) => Boolean(findPluginManifestPath(root)))
          .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
        if (versions[0]) roots.push(versions[0]);
      }
    }
  } catch {
    return [];
  }
  return roots;
}

export function codexCacheMarketplaceEntries(): MarketplacePluginEntry[] {
  return codexCachedPluginRoots().flatMap((root) => {
    try {
      const raw = readRawPluginManifest(root);
      const metadata = readLocalPluginMetadata(root);
      const manifest = readPluginManifest(root).manifest;
      if (!manifest || manifest.tools.length === 0) return [];
      const compatibility = readPluginCompatibility(root);
      const keywords = Array.isArray(raw?.keywords)
        ? raw.keywords.filter((item): item is string => typeof item === 'string')
        : [];
      return [
        {
          id: metadata.id,
          name: metadata.name,
          description: metadata.description,
          category: mapCodexCategory(metadata.id, metadata.category),
          version: metadata.version || basename(root),
          author: manifestAuthor(raw),
          installation:
            compatibility.compatibility === 'supported'
              ? ('AVAILABLE' as const)
              : ('NOT_AVAILABLE' as const),
          authentication: 'ON_INSTALL' as const,
          downloads: 0,
          rating: 0,
          tags: [
            'codex',
            'cache',
            ...keywords,
            ...(compatibility.compatibility === 'needs-adapter' ? ['needs-adapter'] : []),
          ],
          sourceId: 'codex-plugin-cache',
          sourceName: 'Codex plugin cache',
          tools: manifest?.tools ?? [],
          skills: manifest?.skills.map((skill) => skill.name) ?? [],
          commands: manifest?.commands ?? [],
          ...compatibility,
        },
      ];
    } catch {
      return [];
    }
  });
}

export function findCodexCachedPluginRoot(pluginId: string): string | undefined {
  const normalized = normalizeId(pluginId);
  return codexCachedPluginRoots().find((root) => {
    try {
      const manifest = readPluginManifest(root).manifest;
      return readLocalPluginMetadata(root).id === normalized && Boolean(manifest?.tools.length);
    } catch {
      return false;
    }
  });
}

export function findCodexBundledPluginRoot(pluginId: string): string | undefined {
  const normalized = normalizeId(pluginId);
  for (const source of discoverCodexBundledSources()) {
    const candidate = join(source.pluginsRoot, normalized);
    if (findPluginManifestPath(candidate) && readPluginManifest(candidate).manifest?.tools.length) {
      return candidate;
    }
    try {
      for (const entry of readdirSync(source.pluginsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const root = join(source.pluginsRoot, entry.name);
        if (
          findPluginManifestPath(root) &&
          readLocalPluginMetadata(root).id === normalized &&
          readPluginManifest(root).manifest?.tools.length
        ) {
          return root;
        }
      }
    } catch {
      // Ignore unreadable bundled sources.
    }
  }
  return undefined;
}

export function codexBundledMarketplaceEntries(): MarketplacePluginEntry[] {
  return discoverCodexBundledSources().flatMap((source) => {
    try {
      return readdirSync(source.pluginsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry): MarketplacePluginEntry | null => {
          const root = join(source.pluginsRoot, entry.name);
          if (!findPluginManifestPath(root)) return null;
          try {
            const raw = readRawPluginManifest(root);
            const metadata = readLocalPluginMetadata(root);
            const manifest = readPluginManifest(root).manifest;
            if (!manifest || manifest.tools.length === 0) return null;
            const compatibility = readPluginCompatibility(root);
            const iface = raw?.interface as Record<string, unknown> | undefined;
            const keywords = Array.isArray(raw?.keywords)
              ? raw.keywords.filter((item): item is string => typeof item === 'string')
              : [];
            return {
              id: metadata.id,
              name: metadata.name,
              description: metadata.description,
              category: mapCodexCategory(metadata.id, metadata.category),
              version: metadata.version || source.version || 'bundled',
              author: manifestAuthor(raw),
              installation:
                compatibility.compatibility === 'supported' ? 'AVAILABLE' : 'NOT_AVAILABLE',
              authentication: 'ON_INSTALL',
              downloads: 0,
              rating: 0,
              tags: [
                'codex',
                'openai',
                source.version ? `codex-${source.version}` : 'codex-bundled',
                ...keywords,
                typeof iface?.category === 'string' ? iface.category : '',
                ...(compatibility.compatibility === 'needs-adapter' ? ['needs-adapter'] : []),
              ].filter(Boolean),
              sourceId: source.id,
              sourceName: source.name,
              tools: manifest.tools,
              skills: manifest.skills.map((skill) => skill.name),
              commands: manifest.commands,
              ...compatibility,
            };
          } catch {
            return null;
          }
        })
        .filter((entry): entry is MarketplacePluginEntry => entry !== null);
    } catch {
      return [];
    }
  });
}
