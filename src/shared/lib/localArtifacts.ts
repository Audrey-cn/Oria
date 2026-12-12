import { isHttpOrHttpsUrl } from './artifactPreviewKind';

/** Local file references shared by Markdown, artifact cards and Bot history projection. */
const KNOWN_EXTENSION =
  /\.(?:mdx?|html?|pdf|svg|png|jpe?g|gif|webp|bmp|ico|csv|tsv|xlsx?|docx?|pptx?|tsx?|jsx?|mjs|cjs|py|go|rs|java|c|cpp|h|hpp|css|scss|less|json|ya?ml|xml|toml|ini|cfg|sql|graphql|sh|bash|zsh|ps1|bat|vue|svelte|astro|txt|log|zip)$/i;

/** Conclusion / deliverable file extensions eligible for standalone Artifact Cards. */
const DELIVERABLE_EXTENSION =
  /\.(?:mdx?|markdown|txt|html?|pdf|svg|png|jpe?g|gif|webp|avif|bmp|tiff?|csv|tsv|xlsx?|ods|docx?|odt|pptx?|odp|zip|gz|tgz|tar|bz2|rar|7z|xz|mp3|wav|flac|m4a|ogg|aac|mp4|mov|avi|mkv|webm)$/i;

/** Internal runtime, cache, VCS, and dependency directories that must never surface as Artifact Cards. */
const INTERNAL_ARTIFACT_SEGMENT =
  /(?:^|\/)(?:\.oria-core|\.hermes|\.git|skills|runtime|bootstrap-cache|node_modules|__pycache__|\.cache|\.venv|venv|\.pytest_cache|dist|build)(?:\/|$)/i;
const INTERNAL_ARTIFACT_BASENAME = /^(?:SKILL|SOUL|MEMORY|AGENTS|CLAUDE|TOOLS|HEARTBEAT)\.md$/i;

export function isDeliverableArtifactPath(path: string): boolean {
  const normalized = path.trim().replaceAll('\\', '/');
  if (!normalized || INTERNAL_ARTIFACT_SEGMENT.test(normalized)) return false;
  const basename = normalized.split('/').at(-1) ?? '';
  if (!basename || basename.startsWith('.') || INTERNAL_ARTIFACT_BASENAME.test(basename))
    return false;
  return DELIVERABLE_EXTENSION.test(basename);
}

export function deliverableKindLabel(path: string, language: 'zh' | 'en'): string {
  const ext = (path.split('.').at(-1) ?? '').toLowerCase();
  if (ext === 'md' || ext === 'mdx') return 'Markdown';
  if (ext === 'pdf') return 'PDF';
  if (ext === 'html' || ext === 'htm') return language === 'zh' ? 'HTML 原型' : 'HTML';
  if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif'].includes(ext))
    return language === 'zh' ? '图片' : 'Image';
  if (['xlsx', 'xls', 'csv', 'tsv'].includes(ext))
    return language === 'zh' ? '表格' : 'Spreadsheet';
  if (['docx', 'doc'].includes(ext)) return language === 'zh' ? '文档' : 'Document';
  if (['pptx', 'ppt'].includes(ext)) return language === 'zh' ? '演示稿' : 'Slides';
  return language === 'zh' ? '文件' : 'File';
}

export function findExplicitFileUrls(text: string): string[] {
  const urls: string[] = [];
  for (const match of text.matchAll(/file:\/\/[^\s`<>"()[\]{}]+/gi)) {
    const raw = match[0].replace(/[,;.!?'，。；：！？]+$/gu, '');
    const path = localFilePath(raw);
    if (path) urls.push(path);
  }
  return urls;
}

/**
 * Markdown encodes backslashes and non-ASCII text before urlTransform runs.
 * Decode drive destinations only here, never paths from the filesystem itself.
 * Return undefined for other URLs and an empty string for invalid drive URLs.
 */
export function markdownWindowsPath(value: string): string | undefined {
  const source = value.replace(/^filePathLink:/i, '');
  if (!/^[a-z]:/i.test(source)) return undefined;
  try {
    const path = decodeURIComponent(source);
    // Require a single root separator, never a drive-relative path or x://host.
    return /^[a-z]:[\\/][^\\/]/i.test(path) && !/[\r\n\0]/.test(path) ? path : '';
  } catch {
    return '';
  }
}

export function localFilePath(value: string): string | null {
  let path = value.trim().replace(/^filePathLink:/i, '');
  if (/^file:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      if (url.hostname && url.hostname !== 'localhost')
        path = `//${url.hostname}${decodeURIComponent(url.pathname)}`;
      else path = decodeURIComponent(url.pathname);
      if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    } catch {
      return null;
    }
  } else if (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return null;
  path = path.replace(/:\d+(?:[:-]\d+)?$/, '');
  if (!path || /[\r\n\0]/.test(path)) return null;
  if (/\s/.test(path) && !/^(?:\/|~[\\/]|[a-z]:[\\/])/i.test(path)) return null;
  if (/^[\w-]+\.[a-z]{2,}\//i.test(path)) return null;
  if (!KNOWN_EXTENSION.test(path) && !(/[\\/]/.test(path) && /\.[a-z\d]{1,12}$/i.test(path)))
    return null;
  // A bare web domain must never turn into a local file.
  if (!/[\\/]/.test(path) && !KNOWN_EXTENSION.test(path)) return null;
  return path;
}

export interface LocalFileReference {
  path: string;
  start: number;
  end: number;
}
export function findLocalFileReferences(text: string): LocalFileReference[] {
  const references: LocalFileReference[] = [];
  const tokens = /[^\s`<>"()[\]{}（）【】「」『』《》“”‘’，。；：！？]+/gu;
  for (const match of text.matchAll(tokens)) {
    const raw = match[0].replace(
      /^[,;:!?'，。；：！？（）【】「」『』《》“”‘’]+|[,;.!?'，。；：！？（）【】「」『』《》“”‘’]+$/gu,
      ''
    );
    const path = localFilePath(raw);
    if (!path) continue;
    const start = match.index! + match[0].indexOf(raw);
    references.push({ path, start, end: start + raw.length });
  }
  return references;
}

export function resolveArtifactPath(path: string, workspace?: string | null): string {
  const local = localFilePath(path) ?? path;
  if (!workspace || /^(?:[a-z]:[\\/]|\/|\\\\|~[\\/])/i.test(local)) return local;
  const separator = /^[a-z]:\\/i.test(workspace) ? '\\' : '/';
  const joined = `${workspace.replace(/[\\/]+$/, '')}${separator}${local}`.replaceAll('\\', '/');
  const prefix = joined.startsWith('//') ? '//' : joined.startsWith('/') ? '/' : '';
  const parts: string[] = [];
  for (const part of joined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  const resolved = prefix + parts.join('/');
  return separator === '\\' ? resolved.replaceAll('/', '\\') : resolved;
}

/** Compare display paths without changing the path sent to the file bridge. */
export function artifactPathIdentity(path: string, workspace?: string | null): string {
  if (isHttpOrHttpsUrl(path)) return path;
  const resolved = resolveArtifactPath(path, workspace).replaceAll('\\', '/');
  const root = /^(?:[a-z]:\/|\/\/|\/|~\/)/i.exec(resolved)?.[0] ?? '';
  const parts: string[] = [];
  for (const part of resolved.slice(root.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  const identity = root + parts.join('/');
  return /^[a-z]:\/|^\/\//i.test(identity) ? identity.toLowerCase() : identity;
}

/** Exact identities for controls which open their displayed paths directly. */
export function artifactPathIdentities(
  paths: Iterable<string>,
  workspace?: string | null
): Set<string> {
  return new Set(Array.from(paths, (path) => artifactPathIdentity(path, workspace)));
}

export function resolveClaimedArtifactPaths(
  claims: ReadonlySet<string>,
  candidates: readonly string[],
  workspace?: string | null
): ReadonlySet<string> {
  const identities = new Set(candidates.map((path) => artifactPathIdentity(path, workspace)));
  const excluded = new Set<string>();
  for (const claim of claims) {
    const identity = artifactPathIdentity(claim, workspace);
    if (identities.has(identity)) {
      excluded.add(identity);
      continue;
    }
    const local = localFilePath(claim) ?? claim;
    if (isHttpOrHttpsUrl(local) || /[\\/]/.test(local)) continue;
    const name = identity.split('/').at(-1);
    const matches = [...identities].filter(
      (path) => !isHttpOrHttpsUrl(path) && path.split('/').at(-1) === name
    );
    if (matches.length === 1) excluded.add(matches[0]);
  }
  return excluded;
}

/** Harvest explicit output paths and successful write receipts, never read/search prose. */
export function toolArtifactPaths(value: unknown, depth = 0, writeText = false): string[] {
  if (depth > 6 || value == null) return [];
  if (typeof value === 'string') {
    try {
      return toolArtifactPaths(JSON.parse(value), depth + 1, writeText);
    } catch {
      if (!writeText) return [];
      return [
        ...value.matchAll(
          /(?:Wrote|Saved|Created|Updated|Generated|Exported|Rendered)\s+[`"']?([^\s`"']+)/gi
        ),
      ].flatMap((match) => {
        const path = localFilePath(match[1].replace(/[.,;]+$/, ''));
        return path && isDeliverableArtifactPath(path) ? [path] : [];
      });
    }
  }
  if (Array.isArray(value))
    return value.flatMap((entry) => toolArtifactPaths(entry, depth + 1, writeText));
  if (typeof value !== 'object') return [];
  const object = value as Record<string, unknown>;
  if (
    object.is_error === true ||
    object.error ||
    object.status === 'error' ||
    object.status === 'failed'
  )
    return [];
  const name =
    typeof object.name === 'string'
      ? object.name
      : typeof object.toolName === 'string'
        ? object.toolName
        : undefined;
  const writes =
    name !== undefined
      ? /^(?:write|create|save|export|render|generate)(?:_|$)/i.test(name.trim())
      : writeText;
  // Named read/inspect/search/skill/terminal tools cannot promote any nested result paths.
  if (name !== undefined && !writes) return [];
  const paths: string[] = [];
  if (writes && object.args && typeof object.args === 'object') {
    // File contents and command strings are not evidence of another generated file.
    const args = object.args as Record<string, unknown>;
    for (const key of [
      'path',
      'file',
      'filepath',
      'file_path',
      'output',
      'output_path',
      'outputPath',
    ]) {
      if (typeof args[key] === 'string') {
        const path = localFilePath(args[key]);
        if (path) paths.push(path);
      }
    }
  }
  for (const [key, entry] of Object.entries(object)) {
    if (
      /^(?:written_?paths|output_?paths?|file_?paths?|artifact_?paths?|artifacts|files|path|filename|file|filepath|output)$/i.test(
        key
      )
    ) {
      for (const item of Array.isArray(entry) ? entry : [entry]) {
        if (typeof item === 'string') {
          const path = localFilePath(item);
          if (path) paths.push(path);
          else if (key === 'output') paths.push(...toolArtifactPaths(item, depth + 1, writes));
        } else paths.push(...toolArtifactPaths(item, depth + 1, writes));
      }
    } else if (/^(?:result|content|data|tool_results?|toolResults)$/i.test(key))
      paths.push(...toolArtifactPaths(entry, depth + 1, writes));
  }
  return paths.filter(isDeliverableArtifactPath);
}
