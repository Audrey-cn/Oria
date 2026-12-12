import { fileExtensionOf, previewKindForPath } from './artifactPreviewKind';

export type RichArtifactKind = 'html' | 'markdown' | 'table';

export function richArtifactKind(path: string): RichArtifactKind | null {
  const kind = previewKindForPath(path);
  if (kind === 'markdown' || kind === 'html') return kind;
  if (kind === 'text' && ['csv', 'tsv'].includes(fileExtensionOf(path) ?? '')) return 'table';
  return null;
}

export function artifactDocumentTitle(kind: RichArtifactKind, content: string): string | undefined {
  if (kind === 'html') {
    const title = /<title\b[^>]*>([^<]*)<\/title\s*>/i.exec(content)?.[1];
    if (title) {
      const decoder = document.createElement('textarea');
      decoder.innerHTML = title;
      return decoder.value.replace(/\s+/g, ' ').trim() || undefined;
    }
  }
  if (kind === 'markdown') {
    const heading = /^ {0,3}#\s+(.+?)\s*#*\s*$/m.exec(content)?.[1];
    return heading?.replace(/(?:\*\*|__|`)/g, '').trim() || undefined;
  }
  return undefined;
}

export function markdownSnippet(content: string): string {
  return content.trimStart().slice(0, 6000).split(/\r?\n/, 14).join('\n');
}

/** Read delimited rows, including quoted cells, escaped quotes and embedded newlines. */
export function parseArtifactTable(
  content: string,
  delimiter: ',' | '\t',
  rowLimit = Infinity,
  columnLimit = Infinity
): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const pushCell = () => {
    if (row.length < columnLimit) row.push(cell);
    cell = '';
  };

  for (let index = content.charCodeAt(0) === 0xfeff ? 1 : 0; index < content.length; index++) {
    const character = content[index];
    if (character === '"' && quoted && content[index + 1] === '"') {
      cell += '"';
      index++;
    } else if (character === '"' && (quoted || !cell)) {
      quoted = !quoted;
    } else if (!quoted && character === delimiter) {
      pushCell();
    } else if (!quoted && (character === '\n' || character === '\r')) {
      pushCell();
      rows.push(row);
      if (rows.length === rowLimit) return rows;
      row = [];
      if (character === '\r' && content[index + 1] === '\n') index++;
    } else {
      cell += character;
    }
  }
  if (cell || row.length || content.endsWith('"')) {
    pushCell();
    rows.push(row);
  }
  return rows;
}
