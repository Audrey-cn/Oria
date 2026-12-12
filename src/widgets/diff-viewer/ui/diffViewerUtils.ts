import type { DiffFile, DiffLine } from '../model';

export interface DiffSearchMatch {
  start: number;
  end: number;
  index: number;
}

/** Literal, non-overlapping matches in source text; diff headers are not searchable. */
export function lineSearchMatches(content: string, query: string, offset = 0): DiffSearchMatch[] {
  if (!query) return [];
  // Match against the original string so Unicode case folding cannot shift offsets.
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches: DiffSearchMatch[] = [];
  for (const match of content.matchAll(new RegExp(literal, 'gi'))) {
    matches.push({
      start: match.index,
      end: match.index + match[0].length,
      index: offset + matches.length,
    });
  }
  return matches;
}

export function diffSearchMatches(files: DiffFile[], query: string) {
  const byLine = new Map<DiffLine, DiffSearchMatch[]>();
  let count = 0;
  for (const file of files) {
    for (const hunk of file.hunks) {
      for (const line of hunk) {
        if (line.type === 'hunk-header' || line.type === 'file-header') continue;
        const matches = lineSearchMatches(line.content, query, count);
        if (matches.length) byLine.set(line, matches);
        count += matches.length;
      }
    }
  }
  return { byLine, count };
}

/** Find the hunk whose new-side line range contains the requested line. */
export function hunkIndexForLine(file: DiffFile, line: number): number | undefined {
  for (let index = 0; index < file.hunks.length; index++) {
    const numbers = file.hunks[index]
      .map((item) => item.newLineNumber)
      .filter((value): value is number => value !== undefined);
    if (numbers.length === 0) continue;
    if (line >= Math.min(...numbers) && line <= Math.max(...numbers)) return index;
  }
  return undefined;
}
