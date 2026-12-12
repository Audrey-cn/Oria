import katex from 'katex';
import 'katex/dist/katex.min.css';

function renderFormula(source: string, displayMode: boolean): string | null {
  try {
    return katex.renderToString(source, {
      displayMode,
      strict: (errorCode) => (errorCode === 'unicodeTextInMathMode' ? 'ignore' : 'warn'),
    });
  } catch {
    try {
      return katex.renderToString(source, { displayMode, strict: 'ignore', throwOnError: false });
    } catch {
      return null;
    }
  }
}

export default function MathFormula({
  source,
  displayMode,
}: {
  source: string;
  displayMode: boolean;
}) {
  const html = renderFormula(source, displayMode);
  if (html === null) return <span className="katex-error">{source}</span>;
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}
