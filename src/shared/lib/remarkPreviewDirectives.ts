import type { Link, Paragraph, PhrasingContent, Root } from 'mdast';
import type { Plugin } from 'unified';
import { visit } from 'unist-util-visit';
import { isHttpOrHttpsUrl } from './artifactPreviewKind';
import { localFilePath } from './localArtifacts';

export const PREVIEW_DIRECTIVE_PREFIX = 'artifactPreview:';

/** Read quoted attributes from source before CommonMark decodes path backslashes. */
export const remarkPreviewDirectives: Plugin<[], Root> = function () {
  const parse = (value: string) => this.parse(value) as Root;
  return (tree, file) => {
    const source = String(file);
    const quotedParagraphs = new Set<Paragraph>();
    visit(tree, 'blockquote', (quote) => {
      visit(quote, 'paragraph', (paragraph) => {
        quotedParagraphs.add(paragraph);
      });
    });
    visit(tree, 'paragraph', (paragraph) => {
      const start = paragraph.position?.start.offset;
      const end = paragraph.position?.end.offset;
      if (start === undefined || end === undefined) return;
      const raw = source.slice(start, end);
      if (!raw.includes('::preview')) return;
      // Source spans include container markers that are absent from paragraph text.
      const paragraphText = (value: string) =>
        quotedParagraphs.has(paragraph) ? value.replace(/\n[ \t]*(?:>[ \t]*)+/g, '\n') : value;

      const protectedRanges: { start: number; end: number }[] = [];
      visit(paragraph, (node) => {
        if (
          ![
            'inlineCode',
            'link',
            'linkReference',
            'image',
            'imageReference',
            'html',
            'inlineMath',
          ].includes(node.type)
        )
          return;
        const from = node.position?.start.offset;
        const to = node.position?.end.offset;
        if (from === undefined || to === undefined) return;
        // GFM may split a directive's bare URL into a link before this transform.
        if (node.type === 'link' && /^https?:\/\//i.test(source.slice(from, to))) return;
        protectedRanges.push({ start: from, end: to });
      });

      const matches = [
        ...raw.matchAll(/(?<!\\)::preview\s*\{\s*(?:file|url)\s*=\s*(["'])([\s\S]*?)\1\s*\}/g),
      ].flatMap((match) => {
        const from = start + match.index;
        const to = from + match[0].length;
        if (protectedRanges.some((range) => range.start < to && range.end > from)) return [];
        // Preserve surrounding markup; formatting wholly inside an attribute is literal path text.
        if (
          paragraph.children.some((node) => {
            const a = node.position?.start.offset;
            const b = node.position?.end.offset;
            return (
              node.type !== 'text' &&
              a !== undefined &&
              b !== undefined &&
              a < to &&
              b > from &&
              (a < from || b > to)
            );
          })
        )
          return [];
        const value = paragraphText(match[2]).trim();
        const path = localFilePath(value) ?? (isHttpOrHttpsUrl(value) ? value : null);
        return path ? [{ from, to, path }] : [];
      });
      if (!matches.length) return;

      const children: PhrasingContent[] = [];
      function appendRange(from: number, to: number) {
        for (const node of paragraph.children) {
          const a = node.position?.start.offset;
          const b = node.position?.end.offset;
          if (a === undefined || b === undefined || a >= to || b <= from) continue;
          if (a >= from && b <= to) children.push(node);
          else if (node.type === 'text') {
            // Let the configured Markdown parser decode only the retained prose.
            // Sentinels preserve leading/trailing whitespace and inline context.
            const fragment = parse(
              `x${paragraphText(source.slice(Math.max(a, from), Math.min(b, to)))}x`
            );
            let value = '';
            visit(fragment, 'text', (text) => {
              value += text.value;
            });
            children.push({ type: 'text', value: value.slice(1, -1) });
          }
        }
      }
      let cursor = start;
      for (const match of matches) {
        appendRange(cursor, match.from);
        children.push({
          type: 'link',
          url: `${PREVIEW_DIRECTIVE_PREFIX}${encodeURIComponent(match.path)}`,
          children: [{ type: 'text', value: match.path }],
        } satisfies Link);
        cursor = match.to;
      }
      appendRange(cursor, end);
      paragraph.children = children;
    });
  };
};
