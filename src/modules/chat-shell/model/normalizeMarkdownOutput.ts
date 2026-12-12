import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { visit } from 'unist-util-visit';

const parser = unified().use(remarkParse);

/** Repair prose formatting without rewriting any fenced or inline code source. */
export function normalizeMarkdownOutput(content: string): string {
  if (!content) return content;
  const ranges: { start: number; end: number }[] = [];
  // CommonMark covers longer closing fences, streaming fences and backtick runs.
  visit(parser.parse(content), (node) => {
    if (node.type !== 'code' && node.type !== 'inlineCode') return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) ranges.push({ start, end });
  });
  let prefix = '\u0000CODE';
  while (content.includes(prefix)) prefix += '_';
  const preserved: string[] = [];
  let result = content;
  for (const { start, end } of ranges.reverse()) {
    const index = preserved.push(content.slice(start, end)) - 1;
    result = result.slice(0, start) + `${prefix}${index}\u0000` + result.slice(end);
  }

  result = result.replace(
    /^(Sources?|参考来源)([:：])[\t ]*(\[\d+\][^\r\n]*)(\r?)$/gim,
    (_line, header, colon, citations: string, carriage: string) => {
      const items = citations
        .split(/(?<=[\t ])(?=\[\d+\](?:[\t ]|$))/)
        .map((item) => `- ${item.trim()}`);
      const newline = carriage ? '\r\n' : '\n';
      return `${header}${colon}${newline}${items.join(newline)}${carriage}`;
    }
  );
  // Horizontal whitespace only: \s would erase paragraph/list boundaries.
  result = result.replace(/[\t ]{2,}(\[\d+\])/g, ' $1');
  return result.replace(
    new RegExp(`${prefix}(\\d+)\u0000`, 'g'),
    (_match, index: string) => preserved[Number(index)]
  );
}
