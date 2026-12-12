import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { CommentableMarkdown, useDocumentComments } from '../../src/shared/ui/CommentableMarkdown';

afterEach(cleanup);

function ReviewDocument() {
  const comments = useDocumentComments('example');
  return (
    <CommentableMarkdown
      documentKey="example"
      language="zh"
      comments={comments}
      content={`Plain paragraph.

- First bullet
  1. Nested ordered item
- Second bullet

1. First numbered item

   Nested paragraph.

2. Second numbered item

> Quoted text.
>
> - Quoted list item.

| Route | Risk |
| ----- | ---- |
| Canary | Low |
| Direct | High |

\`\`\`js
const count = 1;
\`\`\`

\`\`\`mermaid
graph TD
Start --> End
End --> Done
\`\`\`
`}
      components={{
        pre: ({ children, node }) => {
          const code = node?.children[0];
          return code?.type === 'element' &&
            Array.isArray(code.properties.className) &&
            code.properties.className.includes('language-mermaid') ? (
            <figure aria-label="Rendered Mermaid">Diagram</figure>
          ) : (
            <pre>{children}</pre>
          );
        },
        table: ({ children }) => (
          <div data-custom-table>
            <table>{children}</table>
          </div>
        ),
      }}
    />
  );
}

it('adds one comment trigger per list, quote, table, code block, and rendered diagram', () => {
  const { container } = render(<ReviewDocument />);
  const trigger = (block: Element) => within(block.closest<HTMLElement>('[data-comment-block]')!);
  expect(screen.getAllByRole('button', { name: /^添加批注：/ })).toHaveLength(7);
  for (const list of container.querySelectorAll('[data-comment-block] > :is(ul, ol)')) {
    expect(trigger(list).getAllByRole('button', { name: /^添加批注：/ })).toHaveLength(1);
  }
  expect(container.querySelectorAll('[data-comment-block] > :is(ul, ol)')).toHaveLength(2);
  expect(container.querySelector('li [data-comment-block]')).toBeNull();
  expect(
    trigger(container.querySelector('[data-custom-table]')!).getByRole('button', {
      name: '添加批注：[表格] Route | Risk / Canary | Low',
    })
  ).toBeTruthy();
  expect(
    trigger(container.querySelector('pre')!).getByRole('button', {
      name: '添加批注：[代码] const count = 1;',
    })
  ).toBeTruthy();
  const diagram = trigger(screen.getByLabelText('Rendered Mermaid'));
  fireEvent.click(
    diagram.getByRole('button', { name: /^添加批注：\[流程图\] graph TD\s+Start --> End$/ })
  );
  fireEvent.change(diagram.getByRole('textbox'), { target: { value: 'Add the recovery route.' } });
  fireEvent.click(diagram.getByRole('button', { name: '添加批注' }));
  expect(diagram.getByText('Add the recovery route.')).toBeTruthy();
});
