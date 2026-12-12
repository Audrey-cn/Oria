import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { SKIP, visit } from 'unist-util-visit';
import type { Root } from 'mdast';
import { isHttpOrHttpsUrl } from './artifactPreviewKind';
import { artifactPathIdentity, localFilePath } from './localArtifacts';
import { PREVIEW_DIRECTIVE_PREFIX, remarkPreviewDirectives } from './remarkPreviewDirectives';

export function normalizePreviewMarkdown(content: string): string {
  if (!content.includes('::preview')) return content;
  const tree = unified().use(remarkParse).parse(content);
  const replacements: { start: number; end: number; value: string }[] = [];
  visit(tree, (node) => {
    if (['link', 'linkReference', 'image', 'imageReference'].includes(node.type)) return SKIP;
    if (
      node.type !== 'text' ||
      node.position?.start.offset === undefined ||
      node.position.end.offset === undefined
    )
      return;
    const start = node.position.start.offset;
    const raw = content.slice(start, node.position.end.offset);
    for (const match of raw.matchAll(
      /(?<!\\)::preview[\t ]+(?:"([^"\n]+)"|'([^'\n]+)'|<([^>\n]+)>|([^\s<>"']+))/g
    )) {
      const captured = match[1] ?? match[2] ?? match[3] ?? match[4];
      const value = match[4] ? captured.replace(/[,;.!?，。；：！？]+$/u, '') : captured;
      const path = localFilePath(value) ?? (isHttpOrHttpsUrl(value) ? value : null);
      if (!path || (path.includes('"') && path.includes("'"))) continue;
      const quote = path.includes('"') ? "'" : '"';
      replacements.push({
        start: start + match.index,
        end: start + match.index + match[0].length,
        value: `::preview{file=${quote}${path}${quote}}${match[4] ? captured.slice(value.length) : ''}`,
      });
    }
  });
  let result = content;
  for (const replacement of replacements.reverse()) {
    result = result.slice(0, replacement.start) + replacement.value + result.slice(replacement.end);
  }
  return result;
}

const previewProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkPreviewDirectives);

/** Use the same Markdown transform as rendering, including code/escape guards. */
export function extractPreviewPaths(content: string): string[] {
  if (!content.includes('::preview')) return [];
  const source = normalizePreviewMarkdown(content);
  const tree = previewProcessor.runSync(previewProcessor.parse(source), source);
  const paths = new Set<string>();
  visit(tree, 'link', (node) => {
    if (node.url.startsWith(PREVIEW_DIRECTIVE_PREFIX)) {
      paths.add(decodeURIComponent(node.url.slice(PREVIEW_DIRECTIVE_PREFIX.length)));
    }
  });
  return [...paths];
}

export function remarkUniquePreviewLinks(options: {
  workspace?: string | null;
  excludedPaths: ReadonlySet<string>;
}) {
  return (tree: Root) => {
    const seen = new Set(options.excludedPaths);
    visit(tree, 'paragraph', (paragraph) => {
      paragraph.children = paragraph.children.filter((node) => {
        if (node.type !== 'link' || !node.url.startsWith(PREVIEW_DIRECTIVE_PREFIX)) return true;
        const path = decodeURIComponent(node.url.slice(PREVIEW_DIRECTIVE_PREFIX.length));
        const key = artifactPathIdentity(path, options.workspace);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    });
  };
}
