import { shikiTokenizeWorkbenchLines } from '../../../shared/services/shikiHighlighter';

export interface PreviewCodeToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

const aliases: Record<string, string> = {
  mjs: 'javascript',
  cjs: 'javascript',
  mdx: 'markdown',
  svg: 'html',
  htm: 'html',
  rs: 'rust',
  h: 'cpp',
  hpp: 'cpp',
  cc: 'cpp',
  kt: 'kotlin',
};
export async function highlightPreviewLines(
  content: string,
  language: string
): Promise<PreviewCodeToken[][] | null> {
  const normalized = language.toLowerCase();
  const lang = content.includes('\u001b[') ? 'ansi' : (aliases[normalized] ?? normalized);
  const lines = await shikiTokenizeWorkbenchLines(content, lang);
  return (
    lines?.map((line) =>
      line.map((token) => ({
        ...token,
        color: token.color?.startsWith('var(--oria-') ? token.color : 'var(--oria-text-primary)',
      }))
    ) ?? null
  );
}
