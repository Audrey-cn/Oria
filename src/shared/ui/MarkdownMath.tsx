import { lazy, Suspense, type ReactNode } from 'react';
import type { Root } from 'hast';
import { SKIP, visit } from 'unist-util-visit';

const MathFormula = lazy(() => import('./MathFormula'));

export function rehypeMarkdownMath() {
  return (tree: Root) => {
    visit(tree, 'element', (element) => {
      const child = element.children[0];
      const math = element.tagName === 'pre' && child?.type === 'element' ? child : element;
      const classes = math.properties.className;
      if (!Array.isArray(classes)) return;
      const display =
        classes.includes('math-display') || (math !== element && classes.includes('language-math'));
      if (!display && !classes.includes('math-inline')) return;

      element.tagName = 'oria-math';
      element.properties = { dataDisplay: display ? 'true' : undefined };
      element.children = math.children;
      return SKIP;
    });
  };
}

function MarkdownMath({
  children,
  'data-display': display,
}: {
  children?: ReactNode;
  'data-display'?: string;
}) {
  const source = String(children ?? '');
  const displayMode = display === 'true';
  return (
    <Suspense fallback={displayMode ? <pre>{source}</pre> : <code>{source}</code>}>
      <MathFormula source={source} displayMode={displayMode} />
    </Suspense>
  );
}

export const markdownMathComponents = { 'oria-math': MarkdownMath };
