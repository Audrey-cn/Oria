/**
 * Codex-style file open routing.
 * Maps a file path to the correct viewer in the Electron right sidebar,
 * falling back to external editor for unsupported types.
 *
 * Based on Codex's `open-workspace-file` outcome routing:
 *   plain_text | review_rich_preview | artifact_renderer |
 *   external_file_manager | unsupported_message
 */

export type FileOpenOutcome =
  | 'plain_text' // Open as code in right sidebar
  | 'rich_preview' // Open as formatted preview (HTML, Markdown, image)
  | 'external' // Open in system default app
  | 'unsupported'; // Can't preview — show message

interface FileOpenTarget {
  outcome: FileOpenOutcome;
  /** For 'plain_text': which sidebar panel to use */
  sidePanelView?: 'preview' | 'changes' | 'files';
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp']);
const HTML_EXTS = new Set(['html', 'htm']);
const MD_EXTS = new Set(['md', 'mdx']);
const CODE_EXTS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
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
]);
const PDF_EXTS = new Set(['pdf']);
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

export function routeFileOpen(filePath: string): FileOpenTarget {
  const ext = (filePath.split('.').pop() || '').toLowerCase();

  if (!ext) return { outcome: 'external' };

  if (IMAGE_EXTS.has(ext)) {
    return { outcome: 'rich_preview' }; // Open in preview panel as image
  }

  if (HTML_EXTS.has(ext)) {
    return { outcome: 'rich_preview' }; // Open in preview panel as rendered HTML
  }

  if (MD_EXTS.has(ext)) {
    return { outcome: 'rich_preview' }; // Rendered markdown
  }

  if (PDF_EXTS.has(ext)) {
    return { outcome: 'rich_preview' }; // Built-in PDF viewer (UX-4)
  }

  if (CODE_EXTS.has(ext)) {
    return { outcome: 'plain_text' }; // Open in right sidebar code viewer
  }

  if (UNSUPPORTED_EXTS.has(ext)) {
    return { outcome: 'unsupported' };
  }

  // Unknown extensions → try to preview as text
  return { outcome: 'plain_text' };
}

/**
 * Execute the file open action based on the routing outcome.
 */
export function executeFileOpen(
  filePath: string,
  options: {
    onOpenPreview?: (filePath: string) => void;
    onUnsupported?: (filePath: string) => void;
  } = {}
) {
  const route = routeFileOpen(filePath);

  switch (route.outcome) {
    case 'plain_text':
    case 'rich_preview':
      options.onOpenPreview?.(filePath);
      break;
    case 'external': {
      const opening = window.electronAPI?.openFilePath?.(filePath);
      if (!opening) {
        options.onUnsupported?.(filePath);
        break;
      }
      void opening.then(
        (result) => {
          if (!result.ok) options.onUnsupported?.(filePath);
        },
        () => options.onUnsupported?.(filePath)
      );
      break;
    }
    case 'unsupported':
      options.onUnsupported?.(filePath);
      break;
  }
}
