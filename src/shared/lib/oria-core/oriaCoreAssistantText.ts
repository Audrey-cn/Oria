/**
 * Prepare gateway assistant text for display in Oria.
 * - MEDIA:/path tags are gateway delivery directives; the desktop already has
 *   artifact cards. Literal examples in Markdown code are part of the answer.
 * - Ordered-list numbering should continue across interim/tool boundaries when
 *   the model restarts at 1. after a seal.
 */

/**
 * Only edit prose. Keep the original line endings and skip the line itself when
 * removing a standalone control frame. An unfinished code span can be a live delta.
 */
function cleanAssistantProse(
  text: string,
  clean: (part: string, lineStart: boolean) => string
): string {
  const lines = text.split(/(\r?\n)/);
  const result: string[] = [];
  let fence = '';
  let ticks = 0;
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? '';
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    const info = marker ? line.slice(marker[0].length) : '';
    let cleaned = line;
    if (fence) {
      if (marker?.[1]?.startsWith(fence) && /^[ \t]*$/.test(info)) fence = '';
    } else if (marker && (!marker[1]?.startsWith('`') || !info.includes('`'))) {
      fence = marker[1] ?? '';
      ticks = 0;
    } else if (!/^(?: {4}| {0,3}[\t>])/.test(line)) {
      if (!line.trim()) ticks = 0;
      // A CLI face can itself contain a backtick, as in (´･_･`).
      const faceEnd =
        !ticks && line.includes('`') ? (ORIA_CORE_STATUS_PREFIX_RE.exec(line)?.[0].length ?? 0) : 0;
      let start = 0;
      cleaned = '';
      for (const match of line.matchAll(/`+/g)) {
        const pos = match.index;
        if (pos < faceEnd) continue;
        if (!ticks) {
          let slash = pos;
          while (slash > 0 && line[slash - 1] === '\\') slash--;
          if ((pos - slash) % 2) continue;
          cleaned += clean(line.slice(start, pos), start === 0);
          start = pos;
          ticks = match[0].length;
        } else if (match[0].length === ticks) {
          ticks = 0;
          const end = pos + match[0].length;
          cleaned += line.slice(start, end);
          start = end;
        }
      }
      cleaned += ticks ? line.slice(start) : clean(line.slice(start), start === 0);
      if (cleaned !== line && !cleaned.trim()) continue;
    }
    if (result.length) result.push(lines[i - 1] ?? '');
    result.push(cleaned);
  }
  return result.join('');
}

// Only consume a separator next to the tag, never indentation or Markdown hard breaks elsewhere.
const MEDIA_DIRECTIVE_RE =
  /[ \t]?MEDIA:[ \t]*(?:"[^"]+"|'[^']+'|(?:~?\/|[A-Za-z]:[\\/]|\.{1,2}\/|https?:\/\/|[\w-]+[./])[^\s，。；！？、]+)/g;

export function stripMediaDirectives(text: string): string {
  if (!text || !text.includes('MEDIA:')) return text;
  return cleanAssistantProse(text, (part, lineStart) => {
    const cleaned = part.replace(MEDIA_DIRECTIVE_RE, '');
    return lineStart && part.startsWith('MEDIA:') && cleaned !== part
      ? cleaned.replace(/^[ \t]/, '')
      : cleaned;
  });
}

/** Last ordered-list item number in markdown, or null if none. */
export function lastOrderedListNumber(markdown: string): number | null {
  let last: number | null = null;
  for (const line of markdown.split('\n')) {
    const m = line.match(/^\s*(\d{1,9})[.)]\s+\S/);
    if (m) last = Number(m[1]);
  }
  return last;
}

/** True for blank / ATX / bold-only heading lines that may precede a continued list. */
function isOrderedListPreambleLine(line: string): boolean {
  if (/^\s*$/.test(line)) return true;
  if (/^\s*#{1,6}\s+\S/.test(line)) return true;
  if (/^\s*\*\*[^*].*\*\*\s*$/.test(line)) return true;
  return false;
}

/**
 * If `next` restarts an ordered list at 1 after `previous` ended at N,
 * renumber that leading contiguous list (after optional heading preamble) to N+1.
 * Explicit model numbering that already continues past N is left untouched.
 */
export function continueOrderedListNumbering(previous: string, next: string): string {
  if (!next) return next;
  const last = lastOrderedListNumber(previous);
  if (last == null || last < 1) return next;

  const lines = next.split('\n');
  let i = 0;
  while (i < lines.length && isOrderedListPreambleLine(lines[i] ?? '')) i += 1;
  const first = lines[i]?.match(/^(\s*)(\d{1,9})([.)])(\s+)(.*)$/);
  if (!first) return next;
  const firstNum = Number(first[2]);
  if (firstNum === last + 1) return next;
  if (firstNum !== 1) return next;

  // Full-document replay: same first item body as previous, already continues past last.
  const nextLast = lastOrderedListNumber(next);
  if (nextLast != null && nextLast > last) {
    const prevFirstBody = previous.match(/^\s*\d{1,9}[.)]\s+(\S.*)$/m)?.[1]?.trim();
    const nextFirstBody = (first[5] ?? '').trim();
    if (prevFirstBody && nextFirstBody && prevFirstBody === nextFirstBody) {
      return next;
    }
  }

  let expected = 1;
  let nextNum = last + 1;
  for (; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (/^\s*$/.test(line)) {
      const peek = lines[i + 1] ?? '';
      if (!/^\s*\d{1,9}[.)]\s+\S/.test(peek)) break;
      continue;
    }
    const m = line.match(/^(\s*)(\d{1,9})([.)])(\s+)(.*)$/);
    if (!m) break;
    const n = Number(m[2]);
    if (n !== expected) break;
    lines[i] = `${m[1]}${nextNum}${m[3]}${m[4]}${m[5]}`;
    expected += 1;
    nextNum += 1;
  }
  return lines.join('\n');
}

/** Rewrite each text chunk so ordered lists continue across chunk boundaries. */
export function continueOrderedListAcrossTexts(texts: string[]): string[] {
  const out: string[] = [];
  let prior = '';
  for (const raw of texts) {
    const continued = continueOrderedListNumbering(prior, raw);
    out.push(continued);
    prior = prior ? `${prior}\n${continued}` : continued;
  }
  return out;
}

/** True when text looks like unfinished/unsafe streaming markdown to paint. */
export function hasUnsafeStreamingMarkdownTail(text: string): boolean {
  if (!text) return false;
  // Unclosed fence (close: same char, length >= open, trailing whitespace only)
  {
    let open: { ch: string; len: number } | null = null;
    for (const rawLine of text.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      const m = line.match(/^(`{3,}|~{3,})(.*)$/);
      if (!m) continue;
      const marker = m[1] ?? '';
      const rest = m[2] ?? '';
      const ch = marker[0] ?? '';
      const len = marker.length;
      if (!open) {
        // Opening fence may have an info string; close may not.
        open = { ch, len };
      } else if (ch === open.ch && len >= open.len && /^[ \t]*$/.test(rest)) {
        open = null;
      }
    }
    if (open) return true;
  }
  // Unclosed inline code: odd unescaped backticks outside fences (walker strips fences)
  {
    let inFence = false;
    let fenceCh = '';
    let fenceLen = 0;
    let tickCount = 0;
    for (const rawLine of text.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      const m = line.match(/^(`{3,}|~{3,})(.*)$/);
      if (m) {
        const marker = m[1] ?? '';
        const rest = m[2] ?? '';
        const ch = marker[0] ?? '';
        const len = marker.length;
        if (!inFence) {
          inFence = true;
          fenceCh = ch;
          fenceLen = len;
          continue;
        }
        if (ch === fenceCh && len >= fenceLen && /^[ \t]*$/.test(rest)) {
          inFence = false;
          fenceCh = '';
          fenceLen = 0;
          continue;
        }
      }
      if (inFence) continue;
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] !== '`') continue;
        if (i > 0 && line[i - 1] === '\\') continue;
        tickCount += 1;
      }
    }
    if (tickCount % 2 === 1) return true;
  }
  // Trailing incomplete table row (starts with | but no closing structure yet)
  const lines = text.split('\n');
  let idx = lines.length - 1;
  while (idx >= 0 && /^\s*$/.test(lines[idx] ?? '')) idx -= 1;
  const last = lines[idx] ?? '';
  if (/^\s*\|/.test(last)) {
    // A proper GFM row has at least two pipes
    const pipes = (last.match(/\|/g) ?? []).length;
    if (pipes < 2) return true;
    // Separator row incomplete
    if (/^\s*\|?\s*:?-{1,}\s*$/.test(last)) return true;
  }
  return false;
}

/** Oria Core CLI quiet-mode status frames arrive as thinking.delta: "(face) verb..." */
const ORIA_CORE_STATUS_VERBS =
  'pondering|contemplating|musing|cogitating|ruminating|deliberating|mulling|reflecting|processing|reasoning|analyzing|computing|synthesizing|formulating|brainstorming|thinking|working|planning';

// Require a face or symbol so ordinary prose and Markdown bullets survive.
const ORIA_CORE_STATUS_PREFIX_RE = new RegExp(
  String.raw`^\s*(?:٩?\([^)\n]{0,40}\)\S{0,16}|(?=[^\s\x60]{0,19}[\p{So}_])[^\s\x60]{1,20})\s+(${ORIA_CORE_STATUS_VERBS})(?:\.{2,3}|…)…?\s*`,
  'iu'
);

export function isOriaCoreStatusGlyphFrame(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length <= 48 && ORIA_CORE_STATUS_PREFIX_RE.exec(trimmed)?.[0] === trimmed;
}

export function stripOriaCoreStatusGlyphs(text: string): {
  cleaned: string;
  lastVerb: string | null;
} {
  if (!text || (!text.includes('..') && !text.includes('…')))
    return { cleaned: text, lastVerb: null };
  let lastVerb: string | null = null;
  const cleaned = cleanAssistantProse(text, (part, lineStart) => {
    if (!lineStart) return part;
    const prefix = ORIA_CORE_STATUS_PREFIX_RE.exec(part);
    if (!prefix || prefix[0].trim().length > 48) return part;
    lastVerb = prefix[1]!.toLowerCase();
    return part.slice(prefix[0].length);
  });
  return { cleaned, lastVerb };
}

/** True when live tail is a tiny orphan fragment (e.g. lone CJK char) unsafe to paint. */
export function isOrphanStreamingFragment(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  // Single short token / lone CJK without sentence end
  if (/^[\u4e00-\u9fff]$/u.test(trimmed)) return true;
  // Bare filename-looking token alone (tool-arg / MEDIA residue)
  if (/^[A-Za-z0-9._-]+\.(txt|md|json|png|log|csv)$/u.test(trimmed)) return true;
  // Trailing orphan after newline
  const lines = trimmed.split(/\n/);
  const last = (lines[lines.length - 1] ?? '').trim();
  if (
    lines.length >= 2 &&
    (/^[\u4e00-\u9fff]$/u.test(last) || /^[A-Za-z0-9._-]+\.(txt|md|json|png|log|csv)$/u.test(last))
  ) {
    return true;
  }
  return false;
}
