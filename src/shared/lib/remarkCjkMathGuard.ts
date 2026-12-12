/**
 * remark plugin: LLM markdown often wraps prices in `$...$`, which remark-math
 * parses as inline math. KaTeX cannot render CJK inside math and floods the
 * console with `unicodeTextInMathMode` warnings. Convert any math node that
 * contains Han characters back into plain text so it renders literally and
 * never reaches KaTeX.
 */
import type { Root, Text } from 'mdast';
import { visit } from 'unist-util-visit';
import type { Plugin } from 'unified';

const HAN_RE = /[\p{Script=Han}]/u;

interface MathNodeLike {
  value?: string;
}

export const remarkCjkMathGuard: Plugin = () => {
  return (tree) => {
    const root = tree as Root;
    visit(root, ['math', 'inlineMath'], (node, index, parent) => {
      if (!parent || typeof index !== 'number') return;
      const value = (node as unknown as MathNodeLike).value;
      if (!value || !HAN_RE.test(value)) return;
      const text: Text = { type: 'text', value };
      parent.children[index] = text;
    });
  };
};
