import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';

// Heading levels descend in size and subsection margins tighten.
describe('markdown 标题族 h1–h6（契约 §8.4）', () => {
  const content = '# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6';

  it('h1: 24px / 30px(1.25) / margin 24 0 10 / 600', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).toContain('<h1 class="mt-6 mb-2.5 text-[24px] leading-[1.25] font-semibold');
    expect(html).not.toContain('text-xl font-semibold');
  });

  it('h2: 20px / 25px(1.25)', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).toContain('<h2 class="mt-6 mb-2.5 text-[20px] leading-[1.25] font-semibold');
  });

  it('h3: 17px / 22px with tighter top spacing', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).toContain('<h3 class="mt-5 mb-2.5 text-[17px] leading-[22px] font-semibold');
  });

  it('h4: 16px / 22px with tighter top spacing', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).toContain('<h4 class="mt-4 mb-2.5 text-[16px] leading-[22px] font-semibold');
  });

  it('h5/h6: 15px / 20px', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).toContain('<h5 class="mt-4 mb-2.5 text-[15px] leading-[20px] font-semibold');
    expect(html).toContain('<h6 class="mt-4 mb-2.5 text-[15px] leading-[20px] font-semibold');
  });

  it('根首尾归零保留（MarkdownRoot [&>*:first-child]:mt-0）', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    // 静态标记中 `[&>*` 转义为 `[&amp;&gt;*`
    expect(html).toContain('[&amp;&gt;*:first-child]:mt-0');
    expect(html).toContain('[&amp;&gt;*:last-child]:mb-0');
  });
});
