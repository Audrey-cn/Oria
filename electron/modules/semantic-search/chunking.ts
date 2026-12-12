/**
 * Code chunking (pure). Prefers symbol/function boundaries (from tree-sitter or the
 * heuristic, passed in) so each chunk is a coherent definition; falls back to
 * overlapping line windows for files without symbols. Chunk size is bounded so
 * embeddings stay meaningful and cheap.
 */

import type { RepoSymbol } from '../context-engine/repo-map';
import type { CodeChunk } from './types';

const MAX_CHUNK_LINES = 80;
const WINDOW_LINES = 50;
const WINDOW_OVERLAP = 8;
const MIN_CHUNK_CHARS = 16;
const MAX_CHUNK_CHARS = 4000;

function makeChunk(
  relPath: string,
  startLine: number,
  endLine: number,
  lines: string[],
  symbolName?: string
): CodeChunk | null {
  const slice = lines
    .slice(startLine - 1, endLine)
    .join('\n')
    .trim();
  if (slice.length < MIN_CHUNK_CHARS) return null;
  const text = slice.length > MAX_CHUNK_CHARS ? slice.slice(0, MAX_CHUNK_CHARS) : slice;
  // Prefix with path + symbol so the embedding captures "where" + "what".
  const header = symbolName ? `${relPath} › ${symbolName}` : relPath;
  return {
    id: `${relPath}:${startLine}`,
    relPath,
    startLine,
    endLine,
    text: `${header}\n${text}`,
    symbolName,
  };
}

/**
 * Chunk a file. With `symbols`, each top-level definition becomes a chunk spanning to
 * the next definition (capped); otherwise the file is split into overlapping windows.
 */
export function chunkFile(
  relPath: string,
  content: string,
  symbols?: readonly RepoSymbol[]
): CodeChunk[] {
  const lines = content.split('\n');
  const total = lines.length;
  if (total === 0) return [];

  const chunks: CodeChunk[] = [];

  // Top-level symbols only (avoid duplicating a method inside its class chunk).
  const defs = (symbols ?? [])
    .filter((s) => s.kind !== 'method')
    .slice()
    .sort((a, b) => a.line - b.line);

  if (defs.length > 0) {
    for (let i = 0; i < defs.length; i += 1) {
      const start = defs[i].line;
      const nextStart = i + 1 < defs.length ? defs[i + 1].line : total + 1;
      const end = Math.min(nextStart - 1, start + MAX_CHUNK_LINES - 1, total);
      const chunk = makeChunk(relPath, start, end, lines, defs[i].name);
      if (chunk) chunks.push(chunk);
    }
    if (chunks.length > 0) return chunks;
  }

  // Fallback: overlapping windows.
  for (let start = 1; start <= total; start += WINDOW_LINES - WINDOW_OVERLAP) {
    const end = Math.min(start + WINDOW_LINES - 1, total);
    const chunk = makeChunk(relPath, start, end, lines);
    if (chunk) chunks.push(chunk);
    if (end >= total) break;
  }
  return chunks;
}
