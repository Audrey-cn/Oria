/**
 * Split assistant text so tool/interim seals do not cut an open Markdown construct
 * (numbered/bullet list item, fenced code). The unsafe trailing suffix stays in the
 * live stream until a safe block boundary arrives.
 *
 * Oria Core Desktop seals the interim payload as-is and starts a fresh stream bubble
 * (no markdown-boundary carry). Oria previously kept bare list markers in
 * `streamingText`, which still rendered as orphan "6. / 7. / 1." under tool cards.
 * Bare-marker carry is therefore dropped on interim (see projectOriaCoreEvent); this
 * helper still peels them off seals and exposes a display strip for the live tail.
 */
import { hasUnsafeStreamingMarkdownTail, isOrphanStreamingFragment } from './oriaCoreAssistantText';

export function splitAtSafeMarkdownBoundary(text: string): { sealed: string; carry: string } {
  if (!text) return { sealed: '', carry: '' };

  // Unclosed fence → keep from opening fence onward in carry.
  // Closing fence must use the same char with length >= opening.
  {
    let openAt: number | null = null;
    let openCh = '';
    let openLen = 0;
    let offset = 0;
    for (const rawLine of text.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      const m = line.match(/^(`{3,}|~{3,})(.*)$/);
      if (m) {
        const marker = m[1] ?? '';
        const rest = m[2] ?? '';
        const ch = marker[0] ?? '';
        const len = marker.length;
        if (openAt == null) {
          openAt = offset;
          openCh = ch;
          openLen = len;
        } else if (ch === openCh && len >= openLen && /^[ \t]*$/.test(rest)) {
          openAt = null;
          openCh = '';
          openLen = 0;
        }
      }
      offset += rawLine.length + 1;
    }
    if (openAt != null) {
      return {
        sealed: text.slice(0, openAt).replace(/\s+$/u, ''),
        carry: text.slice(openAt),
      };
    }
  }

  // Unclosed inline code → hold from the last unescaped opening backtick.
  // Walk original text so escaped \` is never treated as a delimiter; skip fences
  // with CommonMark close rules (same char, length >= open).
  {
    let inlineOpenAt: number | null = null;
    let inFence = false;
    let fenceCh = '';
    let fenceLen = 0;
    let offset = 0;
    const lines = text.split('\n');
    for (let li = 0; li < lines.length; li += 1) {
      const rawLine = lines[li] ?? '';
      const line = rawLine.replace(/\r$/, '');
      const fence = line.match(/^(`{3,}|~{3,})(.*)$/);
      if (fence) {
        const marker = fence[1] ?? '```';
        const rest = fence[2] ?? '';
        const ch = marker[0] ?? '`';
        const len = marker.length;
        if (!inFence) {
          inFence = true;
          fenceCh = ch;
          fenceLen = len;
        } else if (ch === fenceCh && len >= fenceLen && /^[ \t]*$/.test(rest)) {
          inFence = false;
          fenceCh = '';
          fenceLen = 0;
        }
      } else if (!inFence) {
        for (let i = 0; i < line.length; i += 1) {
          if (line[i] !== '`') continue;
          if (i > 0 && line[i - 1] === '\\') continue;
          const abs = offset + i;
          inlineOpenAt = inlineOpenAt == null ? abs : null;
        }
      }
      offset += rawLine.length + 1;
    }
    if (inlineOpenAt != null) {
      return {
        sealed: text.slice(0, inlineOpenAt).replace(/\s+$/u, ''),
        carry: text.slice(inlineOpenAt),
      };
    }
  }

  // Incomplete trailing table row
  const lines = text.split('\n');
  let cut = lines.length;
  while (cut > 0) {
    const line = (lines[cut - 1] ?? '').replace(/\r$/, '');
    if (/^\s*$/u.test(line)) {
      cut -= 1;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const pipes = (line.match(/\|/g) ?? []).length;
      if (pipes < 2 || /^\s*\|?\s*:?-{1,}\s*$/.test(line)) {
        cut -= 1;
        continue;
      }
    }
    // Bare marker or marker + whitespace only (indent < 4; 4+ is code)
    if (/^( {0,3})(\d{1,9}[.)]|[-*+])(?:$|[ \t]+)$/u.test(line)) {
      cut -= 1;
      continue;
    }
    break;
  }
  if (cut < lines.length && cut > 0) {
    return {
      sealed: lines.slice(0, cut).join('\n').replace(/\s+$/u, ''),
      carry: lines.slice(cut).join('\n'),
    };
  }
  if (cut === 0) {
    return { sealed: '', carry: text };
  }
  return { sealed: text, carry: '' };
}

/** True when `text` is only blank lines and bare list markers (no item bodies). */
export function isBareListMarkerCarry(text: string): boolean {
  if (!text || !text.trim()) return false;
  // Do not trim the whole string — leading indent on the first line matters (code vs list).
  return text.split(/\n/).every((rawLine) => {
    const line = rawLine.replace(/\r$/, '');
    if (/^\s*$/u.test(line)) return true;
    if (/^ {4,}|^\t/.test(line)) return false;
    return /^( {0,3})(\d{1,9}[.)]|[-*+])(?:$|[ \t]+(?:\u200b|\u200c|\u200d|\ufeff)*)$/u.test(line);
  });
}

/** Drop a trailing run of empty ordered/bullet markers (incl. ZWSP bodies).
 * CommonMark: 4+ space indent is a code block, not a list — leave those alone.
 */
export function stripTrailingEmptyList(text: string): string {
  const lines = text.split('\n');
  let cut = lines.length;
  while (cut > 0) {
    const raw = (lines[cut - 1] ?? '').replace(/\r$/, '');
    if (/^\s*$/u.test(raw)) {
      cut -= 1;
      continue;
    }
    // CommonMark: list marker must be followed by EOL or whitespace (not ZWSP alone).
    const m = raw.match(/^( {0,3})(\d{1,9}[.)]|[-*+])(?:$|[ \t]+(.*))$/u);
    if (!m) break;
    const body = (m[3] ?? '').replace(/(?:\u200b|\u200c|\u200d|\ufeff)/gu, '').trim();
    if (body) break;
    cut -= 1;
  }
  if (cut >= lines.length) return text;
  return lines.slice(0, cut).join('\n').replace(/\s+$/u, '');
}

/** Ordered/bullet list whose every item body is empty or whitespace-only. */
export function isEmptyListOnlyMarkdown(text: string): boolean {
  if (!text || !text.trim()) return false;
  let sawMarker = false;
  for (const rawLine of text.split(/\n/)) {
    const line = rawLine.replace(/\r$/, '');
    if (/^\s*$/u.test(line)) continue;
    // 4+ space indent → code, not list
    if (/^ {4,}|^\t/.test(line)) return false;
    const m = line.match(/^( {0,3})(\d{1,9}[.)]|[-*+])(?:$|[ \t]+(.*))$/u);
    if (!m) return false;
    sawMarker = true;
    if ((m[3] ?? '').replace(/(?:\u200b|\u200c|\u200d|\ufeff)/gu, '').trim()) return false;
  }
  return sawMarker;
}

/**
 * Live-stream display filter: never paint unsafe/half-stripped Markdown.
 * Holds back bare list markers, unclosed fences/inline code, and incomplete tables.
 */
export function visibleStreamingMarkdown(text: string): string {
  if (!text) return '';
  if (isBareListMarkerCarry(text) || isEmptyListOnlyMarkdown(text)) return '';
  // Whole-string orphan only (single token). Multi-line orphans are peeled below.
  if (isOrphanStreamingFragment(text) && !text.includes('\n')) return '';
  const withoutTrailingEmpty = stripTrailingEmptyList(text);
  if (!withoutTrailingEmpty.trim()) return '';
  // Peel trailing orphan fragment only when non-orphan content remains above.
  let work = withoutTrailingEmpty;
  {
    const orphanLine = (last: string) =>
      /^[\u4e00-\u9fff]$/u.test(last) || /^[A-Za-z0-9._-]+\.(txt|md|json|png|log|csv)$/u.test(last);
    const lines = work.split('\n');
    let cut = lines.length;
    while (cut > 0) {
      const last = (lines[cut - 1] ?? '').replace(/\r$/, '').trim();
      if (!last) {
        cut -= 1;
        continue;
      }
      if (!orphanLine(last)) break;
      const hasPrior = lines.slice(0, cut - 1).some((l) => {
        const prev = l.replace(/\r$/, '').trim();
        return Boolean(prev) && !orphanLine(prev);
      });
      if (!hasPrior) break;
      cut -= 1;
    }
    if (cut < lines.length) {
      work = lines.slice(0, cut).join('\n').replace(/\s+$/u, '');
      if (!work.trim()) return '';
    }
  }
  if (hasUnsafeStreamingMarkdownTail(work)) {
    const { sealed, carry } = splitAtSafeMarkdownBoundary(work);
    // If everything is unsafe carry, show nothing rather than garbled fragments.
    if (!sealed.trim() && carry) return '';
    if (
      carry &&
      (isBareListMarkerCarry(carry) ||
        isEmptyListOnlyMarkdown(carry) ||
        hasUnsafeStreamingMarkdownTail(carry) ||
        carry.startsWith('`'))
    ) {
      const out = stripTrailingEmptyList(sealed);
      return isEmptyListOnlyMarkdown(out) || isBareListMarkerCarry(out) ? '' : out;
    }
    const out = stripTrailingEmptyList(sealed);
    return isEmptyListOnlyMarkdown(out) || isBareListMarkerCarry(out) ? '' : out || '';
  }
  const { sealed, carry } = splitAtSafeMarkdownBoundary(work);
  if (carry && (isBareListMarkerCarry(carry) || isEmptyListOnlyMarkdown(carry))) {
    const out = stripTrailingEmptyList(sealed);
    return isEmptyListOnlyMarkdown(out) || isBareListMarkerCarry(out) ? '' : out;
  }
  return work;
}
