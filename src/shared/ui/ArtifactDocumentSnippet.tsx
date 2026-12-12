import type { ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkCallouts } from '../lib/remarkCallouts';
import { markdownSnippet, parseArtifactTable, type RichArtifactKind } from '../lib/artifactSnippet';
import { composeHtmlPreviewDocument } from '../utils/artifactPreview';

function block(role?: string, className?: string) {
  return function SnippetBlock({ children }: { children?: ReactNode }) {
    return (
      <span role={role} className={className ?? 'artifact-snippet-block'}>
        {children}
      </span>
    );
  };
}

const heading = block(undefined, 'artifact-snippet-heading');
const snippetComponents: Components = {
  p: block(),
  h1: heading,
  h2: heading,
  h3: heading,
  h4: heading,
  h5: heading,
  h6: heading,
  blockquote: block(),
  section: block(),
  pre: block(undefined, 'artifact-snippet-code'),
  hr: block(undefined, 'artifact-snippet-rule'),
  ul: block('list'),
  ol: block('list'),
  li: block('listitem', 'artifact-snippet-item'),
  table: block('table', 'artifact-snippet-table'),
  thead: block('rowgroup', 'artifact-snippet-table-head'),
  tbody: block('rowgroup', 'artifact-snippet-table-body'),
  tr: block('row', 'artifact-snippet-table-row'),
  th: block('columnheader', 'artifact-snippet-cell'),
  td: block('cell', 'artifact-snippet-cell'),
  a: ({ children }) => <span>{children}</span>,
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
  input: ({ checked }) => <span>{checked ? '✓ ' : '○ '}</span>,
};

export function ArtifactDocumentSnippet({
  content,
  kind,
  delimiter = ',',
}: {
  content: string;
  kind: RichArtifactKind;
  delimiter?: ',' | '\t';
}) {
  if (kind === 'html') {
    return (
      <iframe
        title=""
        aria-hidden="true"
        tabIndex={-1}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        scrolling="no"
        className="artifact-snippet-frame"
        srcDoc={composeHtmlPreviewDocument(content)}
      />
    );
  }
  if (kind === 'markdown') {
    return (
      <span className="artifact-snippet-sheet">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkCallouts]}
          components={snippetComponents}
          skipHtml
        >
          {markdownSnippet(content)}
        </ReactMarkdown>
      </span>
    );
  }
  const rows = parseArtifactTable(content, delimiter, 5, 5);
  const columns = Math.max(0, ...rows.map((row) => row.length));
  return (
    <span className="artifact-snippet-sheet">
      <span role="table" className="artifact-snippet-table">
        {rows.map((row, index) => (
          <span
            key={index}
            role="row"
            className="artifact-snippet-table-row"
            data-header={index === 0 || undefined}
          >
            {Array.from({ length: columns }, (_, column) => (
              <span
                key={column}
                role={index === 0 ? 'columnheader' : 'cell'}
                className="artifact-snippet-cell"
                data-numeric={index > 0 && /^[-+]?\d[\d,.]*%?$/.test(row[column]?.trim())}
              >
                {row[column]}
              </span>
            ))}
          </span>
        ))}
      </span>
    </span>
  );
}
