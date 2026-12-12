import type { Root, Link, Parent, Text } from 'mdast';
import { visit } from 'unist-util-visit';
import type { Plugin } from 'unified';
import { findLocalFileReferences } from './localArtifacts';

/** Convert local paths in prose to marked links without consuming surrounding text. */
export const remarkFileLinks: Plugin = () => (tree) => {
  visit(tree as Root, 'text', (node: Text, index, parent) => {
    if (index == null || !parent || ['link', 'linkReference'].includes(parent.type)) return;
    const matches = findLocalFileReferences(node.value);
    if (!matches.length) return;
    const children: (Text | Link)[] = [];
    let cursor = 0;
    for (const match of matches) {
      if (match.start > cursor)
        children.push({ type: 'text', value: node.value.slice(cursor, match.start) });
      children.push({
        type: 'link',
        url: `filePathLink:${match.path}`,
        children: [{ type: 'text', value: node.value.slice(match.start, match.end) }],
        data: { hProperties: { className: ['file-path-link'], 'data-file-path': match.path } },
      });
      cursor = match.end;
    }
    if (cursor < node.value.length)
      children.push({ type: 'text', value: node.value.slice(cursor) });
    (parent as Parent).children.splice(index, 1, ...children);
    return index + children.length;
  });
};
