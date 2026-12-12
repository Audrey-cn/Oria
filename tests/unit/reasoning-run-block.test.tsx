import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunBlock } from '../../src/modules/chat-shell/components/RunBlock';

describe('reasoning RunBlock details', () => {
  it('renders the reasoning body when a completed card is expanded', () => {
    const markup = renderToStaticMarkup(
      <RunBlock
        block={{
          id: 'thinking-1',
          kind: 'thinking',
          status: 'complete',
          title: 'Thought through',
          titleKey: 'thinking.reasoning.complete',
          detail: 'I inspected the document and identified the requested section.',
        }}
        language="zh"
        expanded
      />
    );

    expect(markup).toContain('I inspected the document and identified the requested section.');
    expect(markup).toContain('aria-label="收起"');
  });
});
