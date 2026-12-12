import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';

describe('markdown streaming fade（契约 §7.3 门控）', () => {
  it('streaming: sets the [data-markdown-animated] gate and wraps words in fade spans', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'hello world'} language="en" isStreaming />
    );

    expect(html).toContain('data-markdown-animated="true"');
    expect(html).toContain('data-stream-fade-key="0"');
    expect(html).toContain('--fade-delay:0ms');
    expect(html).toContain('class="stream-fade"');
  });

  it('settled: no gate, no fade spans (plain markdown)', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'hello world'} language="en" />);

    expect(html).not.toContain('data-markdown-animated');
    expect(html).not.toContain('data-stream-fade-key');
    expect(html).not.toContain('class="stream-fade"');
    expect(html).toContain('hello world');
  });
});

describe('markdown 引用/行内 code/任务列表（契约 §7.4）', () => {
  it('blockquote: Codex 4px 圆角竖条 + 24px 缩进 + 非斜体', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'> quoted text'} language="zh" />);

    expect(html).toContain('not-italic');
    expect(html).toContain('after:bg-border-strong');
    expect(html).toContain('ps-6');
    expect(html).not.toContain('border-l-2');
  });

  it('inline code: bare mono（无背景药丸）', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'`x`'} language="zh" />);

    const classes = /<code class="([^"]+)">/.exec(html)?.[1];
    expect(classes).toContain('font-mono');
    expect(classes).not.toContain('bg-primary-secondary');
    expect(classes).not.toContain('text-text-200');
  });

  it('GFM task list: real checkbox + task grid li', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'- [x] done\n- [ ] todo'} language="zh" />
    );

    expect(html).toContain('type="checkbox"');
    expect(html).toContain('auto_minmax');
  });

  it('rootClassName overrides the default formatting trio', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'x'} language="zh" rootClassName="text-lg text-text-100/60" />
    );

    expect(html).toContain('text-lg');
    expect(html).not.toContain('text-[14px]');
  });
});
