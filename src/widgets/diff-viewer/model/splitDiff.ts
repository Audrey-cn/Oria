import type { DiffLine } from './parseUnifiedDiff';

/**
 * One row of the side-by-side (split) diff view: the old-side cell pairs with
 * the new-side cell. Either side may be empty (pure addition / deletion).
 */
export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

/**
 * Pair the lines of a hunk into split-view rows, Codex/GitHub style:
 * consecutive runs of removed lines are paired index-wise with the following
 * run of added lines; context lines occupy both sides.
 */
export function buildSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let removedRun: DiffLine[] = [];
  let addedRun: DiffLine[] = [];

  const flushRuns = () => {
    const max = Math.max(removedRun.length, addedRun.length);
    for (let i = 0; i < max; i++) {
      rows.push({
        left: removedRun[i] ?? null,
        right: addedRun[i] ?? null,
      });
    }
    removedRun = [];
    addedRun = [];
  };

  for (const line of lines) {
    if (line.type === 'removed') {
      // A new removed run after additions means a fresh change block.
      if (addedRun.length > 0) flushRuns();
      removedRun.push(line);
      continue;
    }
    if (line.type === 'added') {
      addedRun.push(line);
      continue;
    }
    flushRuns();
    if (line.type === 'context') {
      rows.push({ left: line, right: line });
    }
    // hunk-header / file-header rows are rendered separately by the viewer.
  }
  flushRuns();
  return rows;
}

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  py: 'python',
  rs: 'rust',
  go: 'go',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  css: 'css',
  scss: 'css',
  less: 'css',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  sql: 'sql',
  java: 'java',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  rb: 'ruby',
  php: 'php',
  swift: 'swift',
  kt: 'kotlin',
  kts: 'kotlin',
  scala: 'scala',
  xml: 'xml',
  svg: 'xml',
  ini: 'ini',
  toml: 'ini',
  conf: 'ini',
};

/** Map a file path to a shiki language id (best-effort, plaintext fallback). */
export function languageForFilePath(filePath: string): string {
  const name = filePath.split('/').pop() ?? filePath;
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return EXTENSION_LANGUAGE_MAP[ext] ?? 'plaintext';
}
