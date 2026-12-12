import type { Link, Parent, Root, Text } from 'mdast';
import type { Plugin } from 'unified';
import { visit } from 'unist-util-visit';
import {
  hasWorkspaceFileEvidence,
  isWorkspaceTextFile,
  parseWorkspaceFileLink,
} from '../model/workspaceFileLink';

/** Capture source locations before the shared artifact linker normalizes URLs. */
export const remarkWorkspaceFileLocations: Plugin = () => (tree) => {
  visit(tree as Root, 'text', (node: Text, index, parent) => {
    if (index == null || !parent || ['link', 'linkReference'].includes(parent.type)) return;
    const children: (Text | Link)[] = [];
    let cursor = 0;
    for (const match of node.value.matchAll(/[^\s`<>"()[\]{}]+/g)) {
      const raw = match[0].replace(/[.,;!?，。；！？]+$/gu, '');
      const file = parseWorkspaceFileLink(raw);
      if (!file.lineStart || !hasWorkspaceFileEvidence(raw) || !isWorkspaceTextFile(raw)) continue;
      const start = match.index;
      if (start > cursor) children.push({ type: 'text', value: node.value.slice(cursor, start) });
      children.push({
        type: 'link',
        url: `filePathLink:${file.path}${file.fragment}`,
        children: [{ type: 'text', value: raw }],
      });
      cursor = start + raw.length;
    }
    if (!children.length) return;
    if (cursor < node.value.length)
      children.push({ type: 'text', value: node.value.slice(cursor) });
    (parent as Parent).children.splice(index, 1, ...children);
    return index + children.length;
  });
};
