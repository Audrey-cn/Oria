import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CollapsibleResponse } from '@/features/response-summary';

const longContent = `# Overview\n\n${'This is a long assistant response. '.repeat(80)}\n\n## Details\n\nMore text here.\n\n## Next steps\n\nWrap up.`;
const shortContent = 'A short reply.';

function render(content: string, props: { expanded?: boolean; language?: string } = {}) {
  return renderToStaticMarkup(
    <CollapsibleResponse
      content={content}
      language={props.language ?? 'en'}
      expanded={props.expanded}
    >
      <div data-full-response>{content}</div>
    </CollapsibleResponse>
  );
}

describe('CollapsibleResponse', () => {
  it('renders children directly for short responses', () => {
    const html = render(shortContent);
    expect(html).toContain('data-full-response');
    expect(html).not.toContain('Show full response');
  });

  it('renders long responses expanded by default', () => {
    const html = render(longContent);
    expect(html).toContain('data-full-response');
    expect(html).toContain('Collapse');
    expect(html).not.toContain('Show full response');
  });

  it('collapses a long response behind a summary with an expand control when requested', () => {
    const html = render(longContent, { expanded: false });
    expect(html).toContain('Overview'); // title from first heading
    expect(html).toContain('Outline');
    expect(html).toContain('Details'); // outline entry
    expect(html).toContain('Next steps');
    expect(html).toContain('Show full response');
    // The full response is NOT rendered while collapsed.
    expect(html).not.toContain('data-full-response');
  });

  it('renders the full response with a collapse control when expanded', () => {
    const html = render(longContent, { expanded: true });
    expect(html).toContain('data-full-response');
    expect(html).toContain('Collapse');
    expect(html).not.toContain('Show full response');
  });

  it('localizes to Chinese', () => {
    const html = render(longContent, { language: 'zh', expanded: false });
    expect(html).toContain('展开全文');
    expect(html).toContain('大纲');
  });
});
