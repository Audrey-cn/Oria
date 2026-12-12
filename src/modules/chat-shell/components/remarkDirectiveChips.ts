/**
 * remark plugin: detects `@file:` / `@folder:` / `@url:` / `@session:`
 * directive tokens in markdown text and converts them to link nodes with a
 * special `directiveRef:` marker.
 *
 * The MarkdownRenderer intercepts these links and renders them as directive
 * chips (`data-ref-kind` / `data-ref-id`). The message text itself is never
 * rewritten — chips are presentation only.
 */
import type { Link, Parent, Root, Text } from 'mdast';
import { visit } from 'unist-util-visit';
import type { Plugin } from 'unified';

// Same syntax as the gateway/composer reference pattern: quoted values are
// tried before a bare token so a value containing spaces stays one reference.
// The leading boundary keeps tokens like `myemail@file:data` from chipping.
const DIRECTIVE_RE = /(?<![\w@])@(file|folder|url|session):(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g;

// Micromark parses backtick-quoted values as inline code, splitting a directive
// into `@kind:` text plus an inlineCode node. This reconstructs that pair.
const PREFIX_RE = /(?<![\w@])(@(?:file|folder|url|session):)$/;
const SESSION_TRAILING_PUNCTUATION = /[.,;:!?，。；：！？、…）】》」』)\]}]+$/u;

export interface DirectiveTextPart {
  kind: string;
  /** The directive value with one pair of surrounding quotes removed. */
  value: string;
  /** The raw directive text to display, quotes and all. */
  display: string;
}

export type DirectiveTextSegment = string | DirectiveTextPart;

/**
 * Split raw text into literal chunks and directive tokens. Literal chunks keep
 * their exact text; only directive tokens are candidates for chips.
 */
export function splitDirectiveText(content: string): DirectiveTextSegment[] {
  const segments: DirectiveTextSegment[] = [];
  let cursor = 0;
  for (const match of content.matchAll(DIRECTIVE_RE)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      segments.push(content.slice(cursor, start));
    }
    const rawValue = match[2];
    const quoted = unwrapDirectiveValue(rawValue) !== rawValue;
    const value =
      match[1] === 'session' && !quoted
        ? rawValue.replace(SESSION_TRAILING_PUNCTUATION, '')
        : rawValue;
    const trailing = rawValue.slice(value.length);
    segments.push({
      kind: match[1],
      value: unwrapDirectiveValue(value),
      display: match[0].slice(0, match[0].length - trailing.length),
    });
    if (trailing) segments.push(trailing);
    cursor = start + match[0].length;
  }
  if (cursor < content.length) {
    segments.push(content.slice(cursor));
  }
  return segments;
}

/** Strip one matching pair of backtick / single / double quotes. */
export function unwrapDirectiveValue(raw: string): string {
  if (raw.length >= 2) {
    const head = raw[0];
    const tail = raw[raw.length - 1];
    if (
      (head === '`' && tail === '`') ||
      (head === '"' && tail === '"') ||
      (head === "'" && tail === "'")
    ) {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

function createDirectiveLinkNode(kind: string, value: string, display: string): Link {
  return {
    type: 'link',
    url: `directiveRef:${kind}:${encodeURIComponent(value)}`,
    children: [{ type: 'text', value: display }],
    data: {
      hProperties: {
        'data-ref-kind': kind,
        'data-ref-id': value,
      },
    },
  } as unknown as Link;
}

function replaceTextWithDirectiveLinks(parent: Parent, child: Text, index: number) {
  const parts = splitDirectiveText(child.value);
  if (parts.length === 1 && typeof parts[0] === 'string') return;

  parent.children.splice(index, 1, ...partsToNodes(parts));
}

function partsToNodes(parts: DirectiveTextSegment[]): Array<Text | Link> {
  return parts.map((part) =>
    typeof part === 'string'
      ? { type: 'text', value: part }
      : createDirectiveLinkNode(part.kind, part.value, part.display)
  );
}

/**
 * Splits `text` into directive parts, leaving a trailing bare `@kind:` token
 * out so the caller can merge it with the following node. GFM autolinks and
 * micromark inline code consume the value, so the trailing prefix arrives as
 * literal text; strip it before splitting so the merged chip carries it once.
 */
function splitDirectiveTextExceptTrailingUrl(text: Text): DirectiveTextSegment[] {
  const prefixMatch = PREFIX_RE.exec(text.value);
  const withoutTrailingPrefix = prefixMatch ? text.value.slice(0, prefixMatch.index) : text.value;
  return splitDirectiveText(withoutTrailingPrefix);
}

function spliceWithResidual(
  parent: Parent,
  textIndex: number,
  residual: DirectiveTextSegment[],
  merged: Link
) {
  const nodes = partsToNodes(residual);
  nodes.push(merged);
  parent.children.splice(textIndex, 2, ...nodes);
}

function mergeQuotedDirective(parent: Parent, text: Text, textIndex: number, codeIndex: number) {
  const prefixMatch = PREFIX_RE.exec(text.value);
  if (!prefixMatch) {
    replaceTextWithDirectiveLinks(parent, text, textIndex);
    return;
  }
  const prefix = prefixMatch[1];
  const code = parent.children[codeIndex] as { type: string; value: string };
  const kind = prefix.slice(1, -1);
  const raw = `\`${code.value}\``;
  spliceWithResidual(
    parent,
    textIndex,
    splitDirectiveTextExceptTrailingUrl(text),
    createDirectiveLinkNode(kind, code.value, `${prefix}${raw}`)
  );
}

/**
 * Merges a trailing directive prefix in `text` with the following node when
 * possible. GFM autolinks bare URLs at parse time, so an unquoted
 * `@url:https://...` arrives as `text('@url:')` immediately followed by a
 * `link` node. Any directive in the leading text is still chipped either way.
 */
function mergeGfmAutolinkDirective(parent: Parent, text: Text, textIndex: number, link: Link) {
  const prefixMatch = PREFIX_RE.exec(text.value);
  if (!prefixMatch) {
    replaceTextWithDirectiveLinks(parent, text, textIndex);
    return;
  }
  const kind = prefixMatch[1].slice(1, -1);
  if (kind !== 'url') {
    replaceTextWithDirectiveLinks(parent, text, textIndex);
    return;
  }
  if (!/^https?:\/\//i.test(link.url)) {
    replaceTextWithDirectiveLinks(parent, text, textIndex);
    return;
  }

  const displayUrl = String((link.children[0] as Text | undefined)?.value ?? link.url);
  spliceWithResidual(
    parent,
    textIndex,
    splitDirectiveTextExceptTrailingUrl(text),
    createDirectiveLinkNode(kind, link.url, `@url:${displayUrl}`)
  );
}

export const remarkDirectiveChips: Plugin = () => {
  return (tree) => {
    const root = tree as Root;
    visit(root, 'paragraph', (node: Parent) => {
      for (let i = node.children.length - 1; i >= 0; i--) {
        const child = node.children[i];
        const next = node.children[i + 1];
        if (child.type === 'text' && next?.type === 'inlineCode') {
          mergeQuotedDirective(node, child as Text, i, i + 1);
        } else if (child.type === 'text' && next?.type === 'link') {
          mergeGfmAutolinkDirective(node, child as Text, i, next as Link);
        } else if (child.type === 'text') {
          replaceTextWithDirectiveLinks(node, child as Text, i);
        }
      }
    });
  };
};
