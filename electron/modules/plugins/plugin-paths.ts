import { app } from 'electron';
import { existsSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { basename, dirname, join } from 'path';
import { fileURLToPath } from 'url';

// ─── Bundled Source Discovery ───

export interface CodexBundledSource {
  id: string;
  name: string;
  source: string;
  bundledRoot: string;
  pluginsRoot: string;
  version?: string;
}

function discoverWindowsCodexBundledRoot(): string | null {
  const windowsApps = 'C:\\Program Files\\WindowsApps';
  if (!existsSync(windowsApps)) return null;

  try {
    const entries = readdirSync(windowsApps, { withFileTypes: true });
    const codexDir = entries.find((e) => e.isDirectory() && e.name.startsWith('OpenAI.Codex_'));
    if (!codexDir) return null;
    return join(windowsApps, codexDir.name, 'app', 'resources', 'plugins', 'openai-bundled');
  } catch {
    return null;
  }
}

function maybeAddCodexBundledSource(
  sources: CodexBundledSource[],
  bundledRoot: string,
  label: string,
  version?: string
): void {
  const pluginsRoot = join(bundledRoot, 'plugins');
  if (!existsSync(pluginsRoot)) return;
  if (sources.some((source) => source.bundledRoot === bundledRoot)) return;
  const idVersion = normalizeId(version || label || basename(dirname(dirname(bundledRoot))));
  sources.push({
    id: `codex-bundled-${idVersion || sources.length + 1}`,
    name: version ? `Codex bundled ${version}` : label,
    source: bundledRoot,
    bundledRoot,
    pluginsRoot,
    version,
  });
}

export function discoverCodexBundledSources(): CodexBundledSource[] {
  const sources: CodexBundledSource[] = [];
  if (process.env.NEW_CC_CODEX_BUNDLED_ROOT) {
    maybeAddCodexBundledSource(
      sources,
      process.env.NEW_CC_CODEX_BUNDLED_ROOT,
      'Codex bundled override'
    );
  }
  for (const source of discoverTrustedCodexBundledSources()) {
    if (!sources.some((candidate) => candidate.bundledRoot === source.bundledRoot)) {
      sources.push(source);
    }
  }

  const referenceParents = [
    join(app.getAppPath(), '..', 'references', 'codex-desktop'),
    join(process.cwd(), '..', 'references', 'codex-desktop'),
  ];
  for (const parent of referenceParents) {
    if (!existsSync(parent)) continue;
    try {
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        maybeAddCodexBundledSource(
          sources,
          join(parent, entry.name, 'plugins', 'openai-bundled'),
          `Codex bundled ${entry.name}`,
          entry.name
        );
      }
    } catch {
      // Reference mirrors are optional in packaged builds.
    }
  }

  return sources;
}

/**
 * Return only roots anchored to application/OS resource locations. Developer
 * environment overrides and editable reference mirrors remain useful catalog
 * inputs, but they are not authorization roots for persisted references.
 */
export function discoverTrustedCodexBundledSources(): CodexBundledSource[] {
  const sources: CodexBundledSource[] = [];
  maybeAddCodexBundledSource(
    sources,
    '/Applications/Codex.app/Contents/Resources/plugins/openai-bundled',
    'Codex.app bundled'
  );
  const windowsRoot = discoverWindowsCodexBundledRoot();
  if (windowsRoot) {
    maybeAddCodexBundledSource(sources, windowsRoot, 'Codex Windows bundled');
  }
  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    maybeAddCodexBundledSource(
      sources,
      join(process.resourcesPath, 'plugins', 'openai-bundled'),
      'Oria bundled resources'
    );
  }
  return sources;
}

export function latestCodexBundledSource(): CodexBundledSource | undefined {
  return discoverCodexBundledSources()[0];
}

// ─── Path Helpers ───

export function registryPath(): string {
  return join(app.getPath('userData'), 'plugins.json');
}

export function localPluginsRoot(): string {
  return join(app.getPath('userData'), 'plugins');
}

export function marketplaceCacheRoot(): string {
  return join(app.getPath('userData'), 'plugin-marketplaces');
}

export function now(): string {
  return new Date().toISOString();
}

export function normalizeId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const PLUGIN_ID_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/;

/**
 * Validate an identifier received from an untrusted runtime boundary.
 *
 * `normalizeId` is intentionally retained for deriving IDs from manifests and
 * display names. Runtime requests and persisted records must already contain
 * that canonical value so inputs such as `../plugin` cannot alias an installed
 * plugin after normalization.
 */
export function assertValidPluginId(value: unknown, label = 'Plugin id'): string {
  if (typeof value !== 'string' || !PLUGIN_ID_PATTERN.test(value) || normalizeId(value) !== value) {
    throw new TypeError(
      `${label} must be a canonical lowercase identifier using letters, numbers, hyphens, or underscores.`
    );
  }
  return value;
}

export function sourceToLocalPath(
  source: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const trimmed = source.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('file://')) {
    try {
      const local = fileURLToPath(trimmed, { windows: platform === 'win32' });
      // Some test runtimes (vitest vmThreads) ignore the windows option and return /C:/...
      if (platform === 'win32' && /^\/[A-Za-z]:[\\/]/.test(local)) {
        return local.slice(1).replace(/\//g, '\\');
      }
      return local;
    } catch {
      return null;
    }
  }
  if (/^[a-z]+:\/\//i.test(trimmed)) return null;
  return trimmed;
}

export function gitClonePathForSource(id: string): string {
  return join(marketplaceCacheRoot(), id);
}

export function codexPluginCacheRoot(): string {
  return (
    process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT || join(homedir(), '.codex', 'plugins', 'cache')
  );
}
