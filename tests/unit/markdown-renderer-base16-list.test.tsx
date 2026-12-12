import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';

// 契约 §9：16px 正文（text-lg=NC 自定义 scale 16px/24px = Codex --markdown-font-size
// 16px + --markdown-line-height 24px）+ §8.7 defer 系联动（_List 21px/项间 8px/根级 10px、
// _Paragraph 块距 11px、_HorizontalRule 28px/1px）。
describe('markdown 16px 正文 + 列表/段落/hr（契约 §9）', () => {
  it('默认根：16px/24px（text-lg leading-6），非 14px', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'hello'} language="zh" />);

    expect(html).toContain('text-lg leading-6 text-text-200');
    expect(html).not.toContain('text-[14px]');
  });

  it('p：基座 mt-0 + 块距 11px + 400 + p+List 收 10px', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'para one\n\n- a\n- b'} language="zh" />
    );

    expect(html).toContain('<p class="mt-0 mb-3.5 font-normal');
    expect(html).toContain('[&amp;:has(+ul)]:mb-3.5');
  });

  it('ul（普通）：margin 0 + ps 21px + 项间 8px + 非末位 10px + 嵌套 circle/square', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'- a\n- b\n  - c\n    - d'} language="zh" />
    );

    expect(html).toContain('mt-0 mb-3.5 last:mb-0 list-disc ps-[21px]');
    expect(html).toContain('space-y-1.5');
    expect(html).toContain('[&amp;_ul]:list-[circle]');
    expect(html).toContain('[&amp;_ul_ul]:list-[square]');
    expect(html).not.toContain('space-y-1 pl-5');
  });

  it('ol：decimal + ps 24px + 项间 8px', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'1. a\n2. b'} language="zh" />);

    expect(html).toContain('mt-0 mb-3.5 last:mb-0 list-decimal ps-6');
    expect(html).toContain('space-y-1.5');
  });

  it('li：ps 0.5 + 首末子归零 + 嵌套列表 8/0 + li 内 p+p 11px', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'- a'} language="zh" />);

    expect(html).toContain('ps-0.5 leading-[1.75]');
    expect(html).toContain('[&amp;&gt;ul]:mt-2');
    expect(html).toContain('[&amp;&gt;ul]:mb-0');
    expect(html).toContain('[&amp;&gt;*:first-child]:mt-0');
    expect(html).toContain('[&amp;&gt;*:last-child]:mb-0');
    expect(html).toContain('[&amp;&gt;p+p]:mt-[11px]');
  });

  it('任务列表：新列表边距模型 + 保留批2 grid', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'- [x] done\n- [ ] todo'} language="zh" />
    );

    expect(html).toContain('mt-0 mb-3.5 last:mb-0 list-none space-y-1.5 p-0');
    expect(html).toContain('auto_minmax');
  });

  it('hr：clear both + 28px + 1px border-top strong + 后继归零', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'a\n\n---\n\nb'} language="zh" />);

    expect(html).toContain('clear-both my-7 h-0 border-0 border-t border-border-strong');
    expect(html).toContain('[&amp;+*]:mt-0');
    expect(html).not.toContain('border-border-subtle');
  });

  it('根首尾归零依旧（末位 p 无 11px）', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'tail'} language="zh" />);

    expect(html).toContain('[&amp;&gt;*:last-child]:mb-0');
  });
});
