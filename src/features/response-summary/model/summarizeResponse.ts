/**
 * Deterministic extractive summary for long assistant responses (C-6 core).
 *
 * Pure, no model call: decides whether a response is long enough to collapse,
 * and derives a one-line title, a heading outline, and a plain-text preview.
 * The caller keeps the FULL text (for context and "expand"); this never mutates
 * or replaces content. A model-assisted summary can layer on top later, reusing
 * this as the cheap default / fallback (mirrors the Context Engine extractive
 * fallback).
 */

export interface ResponseSummaryOptions {
  /** Collapse when content exceeds this many characters. */
  charThreshold?: number;
  /** ...or this many lines. */
  lineThreshold?: number;
  /** Preview length in characters. */
  previewChars?: number;
  /** Max headings kept in the outline. */
  maxOutline?: number;
}

export interface ResponseSummary {
  shouldCollapse: boolean;
  /** Best one-line gist (first heading, else first sentence). */
  title: string;
  /** Markdown headings, de-duplicated and capped. */
  outline: string[];
  /** Plain-text preview, truncated with an ellipsis. */
  preview: string;
  charCount: number;
  lineCount: number;
}

const DEFAULTS = {
  charThreshold: 1400,
  lineThreshold: 32,
  previewChars: 240,
  maxOutline: 6,
} as const;

const HEADING_RE = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/;

function extractHeadings(content: string, max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of content.split('\n')) {
    const match = line.match(HEADING_RE);
    if (!match) continue;
    const text = stripInline(match[1]).trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

/** Strip inline markdown markers for plain-text rendering. */
function stripInline(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}

/** Convert markdown to a rough plain-text stream (drops code blocks, markers). */
function toPlainText(content: string): string {
  const withoutCode = content.replace(/```[\s\S]*?```/g, ' ').replace(/~~~[\s\S]*?~~~/g, ' ');
  return withoutCode
    .split('\n')
    .map((line) =>
      stripInline(
        line
          .replace(HEADING_RE, '$1')
          .replace(/^\s{0,3}>\s?/, '')
          .replace(/^\s*[-*+]\s+/, '')
          .replace(/^\s*\d+\.\s+/, '')
      )
    )
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstSentence(text: string, cap: number): string {
  if (!text) return '';
  const match = text.match(/^.*?[.!?。！？](\s|$)/);
  const sentence = (match ? match[0] : text).trim();
  return sentence.length > cap ? `${sentence.slice(0, cap - 1).trimEnd()}…` : sentence;
}

export function summarizeResponse(
  content: string,
  options: ResponseSummaryOptions = {}
): ResponseSummary {
  const charThreshold = options.charThreshold ?? DEFAULTS.charThreshold;
  const lineThreshold = options.lineThreshold ?? DEFAULTS.lineThreshold;
  const previewChars = options.previewChars ?? DEFAULTS.previewChars;
  const maxOutline = options.maxOutline ?? DEFAULTS.maxOutline;

  const text = content ?? '';
  const charCount = text.length;
  const lineCount = text === '' ? 0 : text.split('\n').length;
  const shouldCollapse = charCount > charThreshold || lineCount > lineThreshold;

  const outline = extractHeadings(text, maxOutline);
  const plain = toPlainText(text);
  const preview =
    plain.length > previewChars ? `${plain.slice(0, previewChars - 1).trimEnd()}…` : plain;
  const title = outline[0] ?? firstSentence(plain, 80);

  return { shouldCollapse, title, outline, preview, charCount, lineCount };
}
