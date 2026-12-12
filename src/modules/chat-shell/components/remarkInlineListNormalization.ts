import type { BlockContent, List, ListItem, Paragraph, PhrasingContent, Root } from 'mdast';

const CIRCLED_DIGITS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

const SOURCES_HEADER_RE =
  /^(?:sources?|references?|citations?|参考来源|参考资料|引用来源|信息来源|来源|引用)\s*[:：]\s*/i;

type MarkerMatch = {
  /** Index of the child node inside `paragraph.children` */
  nodeIndex: number;
  /** Character offset inside that text node where the marker starts */
  start: number;
  /** Character offset inside that text node where the marker ends */
  end: number;
  /** 1-based ordinal parsed from the marker */
  ordinal: number;
};

type SplitPattern = {
  kind: 'sources' | 'circled' | 'numbered';
  leadInEndNodeIndex: number;
  leadInEndOffset: number;
  markers: MarkerMatch[];
};

function plainTextOf(nodes: readonly PhrasingContent[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text' || node.type === 'inlineCode') {
      out += node.value;
    } else if ('children' in node && Array.isArray(node.children)) {
      out += plainTextOf(node.children as PhrasingContent[]);
    }
  }
  return out;
}

function slicePhrasing(
  children: readonly PhrasingContent[],
  fromNode: number,
  fromOffset: number,
  toNode: number,
  toOffset: number
): PhrasingContent[] {
  const result: PhrasingContent[] = [];
  for (let i = fromNode; i <= toNode && i < children.length; i++) {
    const child = children[i];
    if (child.type === 'text') {
      const start = i === fromNode ? fromOffset : 0;
      const end = i === toNode ? toOffset : child.value.length;
      const slice = child.value.slice(start, end);
      if (slice) result.push({ type: 'text', value: slice });
    } else if (i > fromNode || fromOffset === 0) {
      if (i < toNode || toOffset > 0) {
        result.push(child);
      }
    }
  }
  // Trim leading/trailing whitespace on boundary text nodes.
  while (result.length > 0 && result[0].type === 'text') {
    const trimmed = result[0].value.replace(/^[\s|｜;；]+/, '');
    if (trimmed) {
      result[0] = { type: 'text', value: trimmed };
      break;
    }
    result.shift();
  }
  while (result.length > 0) {
    const last = result[result.length - 1];
    if (last.type !== 'text') break;
    const trimmed = last.value.replace(/[\s|｜]+$/, '');
    if (trimmed) {
      result[result.length - 1] = { type: 'text', value: trimmed };
      break;
    }
    result.pop();
  }
  return result;
}

function collectSequentialMarkers(
  children: readonly PhrasingContent[],
  startNodeIndex: number,
  startOffset: number,
  regex: RegExp,
  parseOrdinal: (match: RegExpExecArray) => number
): MarkerMatch[] {
  const matches: MarkerMatch[] = [];
  let expected = 1;
  for (let i = startNodeIndex; i < children.length; i++) {
    const child = children[i];
    if (child.type !== 'text') continue;
    const offsetBase = i === startNodeIndex ? startOffset : 0;
    const slice = child.value.slice(offsetBase);
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(slice)) !== null) {
      const ordinal = parseOrdinal(m);
      if (ordinal === expected) {
        matches.push({
          nodeIndex: i,
          start: offsetBase + m.index,
          end: offsetBase + m.index + m[0].length,
          ordinal,
        });
        expected += 1;
      }
    }
  }
  return matches;
}

function hasAnyLink(nodes: readonly PhrasingContent[]): boolean {
  return nodes.some(
    (node) =>
      node.type === 'link' ||
      ('children' in node &&
        Array.isArray(node.children) &&
        hasAnyLink(node.children as PhrasingContent[]))
  );
}

function detectSourcesLeadIn(
  children: readonly PhrasingContent[]
): { nodeIndex: number; offset: number } | null {
  const first = children[0];
  if (!first) return null;
  if (first.type === 'text') {
    const m = SOURCES_HEADER_RE.exec(first.value);
    if (m) return { nodeIndex: 0, offset: m[0].length };
  }
  // Support bold label like `**Sources:** [1] ...` or `**参考来源：** [1] ...`
  if (first.type === 'strong' && first.children.length === 1 && first.children[0].type === 'text') {
    const labelText = first.children[0].value.trim();
    if (SOURCES_HEADER_RE.test(labelText)) {
      return { nodeIndex: 1, offset: 0 };
    }
  }
  return null;
}

function detectColonLeadIn(
  children: readonly PhrasingContent[],
  maxPrefixChars: number
): { nodeIndex: number; offset: number } | null {
  const first = children[0];
  if (!first) return null;
  if (first.type === 'text') {
    const m = /^([^:\n：]{1,40}[:：])\s*/.exec(first.value);
    if (m && m[1].length <= maxPrefixChars) {
      return { nodeIndex: 0, offset: m[0].length };
    }
  }
  if (first.type === 'strong' && first.children.length === 1 && first.children[0].type === 'text') {
    const labelText = first.children[0].value.trim();
    if (/^[^:\n：]{1,40}[:：]$/.test(labelText) && labelText.length <= maxPrefixChars) {
      return { nodeIndex: 1, offset: 0 };
    }
  }
  return null;
}

function detectSplitPattern(paragraph: Paragraph): SplitPattern | null {
  const { children } = paragraph;
  if (children.length === 0) return null;

  // 1. Sources / References: [1] ... [2] ...
  const sourcesLead = detectSourcesLeadIn(children);
  if (sourcesLead && sourcesLead.nodeIndex < children.length) {
    const markers = collectSequentialMarkers(
      children,
      sourcesLead.nodeIndex,
      sourcesLead.offset,
      /(?:^|[\s|｜])\[(\d+)\]\s*/g,
      (m) => Number(m[1])
    );
    if (markers.length >= 2 || (markers.length === 1 && hasAnyLink(children))) {
      return {
        kind: 'sources',
        leadInEndNodeIndex: sourcesLead.nodeIndex,
        leadInEndOffset: sourcesLead.offset,
        markers,
      };
    }
  }

  // 2. Circled-number enumeration: ① ... ② ... (optionally after `标签：`)
  const circledLead = detectColonLeadIn(children, 40);
  const circledStartNode = circledLead ? circledLead.nodeIndex : 0;
  const circledStartOffset = circledLead ? circledLead.offset : 0;
  const circledMarkers = collectSequentialMarkers(
    children,
    circledStartNode,
    circledStartOffset,
    /([①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳])\s*/g,
    (m) => CIRCLED_DIGITS.indexOf(m[1]) + 1
  );
  if (circledMarkers.length >= 2) {
    // Only split if circled markers start near the lead-in or beginning of paragraph
    const leadEndNode = circledLead ? circledLead.nodeIndex : circledMarkers[0].nodeIndex;
    const leadEndOffset = circledLead ? circledLead.offset : circledMarkers[0].start;
    return {
      kind: 'circled',
      leadInEndNodeIndex: leadEndNode,
      leadInEndOffset: leadEndOffset,
      markers: circledMarkers,
    };
  }

  // 3. Colon + inline numbered enumeration: `标签：(1) ... (2) ...` / `（1）...（2）...` / `1) ... 2) ...` / `1. ... 2. ...`
  const colonLead = detectColonLeadIn(children, 36);
  if (colonLead && colonLead.nodeIndex < children.length) {
    const numberedRegexes: RegExp[] = [
      /(?:^|[\s;；，,。])(?:\((\d+)\)|（(\d+)）)\s*/g,
      /(?:^|[\s;；，,。])(\d+)\)\s+/g,
      /(?:^|[\s;；。])(\d+)\.\s+/g,
    ];
    for (const regex of numberedRegexes) {
      const markers = collectSequentialMarkers(
        children,
        colonLead.nodeIndex,
        colonLead.offset,
        regex,
        (m) => Number(m[1] ?? m[2])
      );
      if (markers.length >= 2) {
        return {
          kind: 'numbered',
          leadInEndNodeIndex: colonLead.nodeIndex,
          leadInEndOffset: colonLead.offset,
          markers,
        };
      }
    }
  }

  return null;
}

function splitParagraph(paragraph: Paragraph, pattern: SplitPattern): BlockContent[] | null {
  const { children } = paragraph;
  const { markers } = pattern;
  if (markers.length === 0) return null;

  // Build ordered list items from each marker span.
  const items: ListItem[] = [];
  for (let i = 0; i < markers.length; i++) {
    const current = markers[i];
    const next = markers[i + 1];
    const endNode = next ? next.nodeIndex : children.length - 1;
    const lastChild = children[endNode];
    const endOffset = next ? next.start : lastChild.type === 'text' ? lastChild.value.length : 1;
    const itemChildren = slicePhrasing(
      children,
      current.nodeIndex,
      current.end,
      endNode,
      endOffset
    );
    const textLen = plainTextOf(itemChildren).replace(/\s+/g, '').length;
    // Guardrail: avoid splitting short parenthetical citations like `see: (1) and (2)`.
    if (pattern.kind !== 'sources' && textLen < 4) return null;
    if (itemChildren.length === 0) return null;
    items.push({
      type: 'listItem',
      spread: false,
      children: [{ type: 'paragraph', children: itemChildren }],
    });
  }

  const output: BlockContent[] = [];
  // Emit lead-in paragraph if there is non-empty text before the first marker.
  const leadChildren = slicePhrasing(
    children,
    0,
    0,
    pattern.leadInEndNodeIndex,
    pattern.leadInEndOffset
  );
  if (leadChildren.length > 0 && plainTextOf(leadChildren).trim().length > 0) {
    output.push({ type: 'paragraph', children: leadChildren });
  }

  const list: List = {
    type: 'list',
    ordered: true,
    start: 1,
    spread: false,
    children: items,
  };
  output.push(list);
  return output;
}

/**
 * Normalizes cramped inline numbered blocks (e.g. `Sources: [1] ... [2] ...`,
 * `精读发现：① ... ② ...`, `步骤：(1) ... (2) ...`) into clean multi-line
 * lead-in + ordered list AST nodes while preserving links, inline code, and
 * emphasis intact.
 */
export function normalizeInlineListsInTree(tree: Root): void {
  const transformContainer = (children: BlockContent[]) => {
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      if (node.type === 'blockquote') {
        transformContainer(node.children as BlockContent[]);
        continue;
      }
      if (node.type !== 'paragraph') continue;
      const pattern = detectSplitPattern(node);
      if (!pattern) continue;
      const replacement = splitParagraph(node, pattern);
      if (!replacement) continue;
      children.splice(i, 1, ...replacement);
      i += replacement.length - 1;
    }
  };
  transformContainer(tree.children as BlockContent[]);
}
