import type { Root } from 'mdast';
import { visit } from 'unist-util-visit';

export function remarkCallouts() {
  return (tree: Root) => {
    visit(tree, 'blockquote', (node) => {
      const paragraph = node.children[0];
      if (paragraph?.type !== 'paragraph') return;
      const first = paragraph.children[0];
      if (first?.type !== 'text') return;
      const marker = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][\t ]*(?:\r?\n)?/.exec(first.value);
      if (!marker) return;

      node.data = {
        ...node.data,
        hProperties: { ...node.data?.hProperties, 'data-callout': marker[1].toLowerCase() },
      };
      first.value = first.value.slice(marker[0].length);
      if (!first.value) {
        paragraph.children.shift();
        if (paragraph.children[0]?.type === 'break') paragraph.children.shift();
        if (!paragraph.children.length) node.children.shift();
      }
    });
  };
}
