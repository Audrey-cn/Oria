import type { Link, Parent, Root, Text } from 'mdast';
import type { Plugin } from 'unified';
import { visit } from 'unist-util-visit';
import { findLocalFileReferences } from '../../../shared/lib/localArtifacts';
import { hasWorkspaceFileEvidence } from '../model/workspaceFileLink';

/** Workbench requires path evidence; a bare extension may just be a tech name. */
export const remarkFileLinks: Plugin = () => (tree) => {
  visit(tree as Root, 'text', (node: Text, index, parent) => {
    if (index == null || !parent || ['link', 'linkReference'].includes(parent.type)) return;
    const matches = findLocalFileReferences(node.value).filter((match) =>
      hasWorkspaceFileEvidence(node.value.slice(match.start, match.end))
    );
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
      });
      cursor = match.end;
    }
    if (cursor < node.value.length)
      children.push({ type: 'text', value: node.value.slice(cursor) });
    (parent as Parent).children.splice(index, 1, ...children);
    return index + children.length;
  });
};
