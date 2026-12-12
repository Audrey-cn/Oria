/**
 * UX-4 Quick Look type routing for artifact paths / URLs.
 * unsupported → hand straight to the system default app (no overlay).
 */

export type ArtifactQuickLookKind =
  'html' | 'markdown' | 'code' | 'text' | 'image' | 'pdf' | 'url' | 'unsupported';

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp']);
const HTML_EXTS = new Set(['html', 'htm']);
const MD_EXTS = new Set(['md', 'mdx']);
const PDF_EXTS = new Set(['pdf']);
const CODE_EXTS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'go',
  'rs',
  'java',
  'c',
  'cpp',
  'h',
  'hpp',
  'css',
  'scss',
  'less',
  'json',
  'yaml',
  'yml',
  'xml',
  'toml',
  'ini',
  'cfg',
  'sql',
  'graphql',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'vue',
  'svelte',
  'astro',
  'txt',
  'log',
]);
const UNSUPPORTED_EXTS = new Set([
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'zip',
  'tar',
  'gz',
  'rar',
  '7z',
  'bz2',
  'mp4',
  'mov',
  'avi',
  'mkv',
  'webm',
  'mp3',
  'wav',
  'flac',
  'exe',
  'dll',
  'so',
  'dylib',
  'bin',
  'wasm',
]);

export function fileExtensionOf(value: string): string | undefined {
  let pathname = value.split(/[?#]/, 1)[0];
  try {
    pathname = new URL(value).pathname;
  } catch {
    // A workspace-relative path is already usable as supplied.
  }
  const name = pathname.split(/[\\/]/).at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : undefined;
}

export function isCodeFileExtension(extension: string) {
  return CODE_EXTS.has(extension) && extension !== 'txt' && extension !== 'log';
}

export function isHttpOrHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Classify a path or URL for Quick Look. */
export function previewKindForPath(value: string): ArtifactQuickLookKind {
  const trimmed = value.trim();
  if (!trimmed) return 'unsupported';
  if (isHttpOrHttpsUrl(trimmed)) return 'url';

  const ext = fileExtensionOf(trimmed);
  if (!ext) return 'unsupported';
  if (HTML_EXTS.has(ext)) return 'html';
  if (MD_EXTS.has(ext)) return 'markdown';
  if (PDF_EXTS.has(ext)) return 'pdf';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (UNSUPPORTED_EXTS.has(ext)) return 'unsupported';
  if (CODE_EXTS.has(ext)) return ext === 'txt' || ext === 'log' ? 'text' : 'code';
  // Unknown extension with a dot → try as text in Quick Look.
  return 'text';
}

/** True when a single click should open Quick Look instead of system open. */
export function shouldOpenQuickLook(value: string): boolean {
  const kind = previewKindForPath(value);
  return kind !== 'unsupported';
}
