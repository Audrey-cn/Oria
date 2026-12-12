import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';

describe('remarkInlineListNormalization — output formatting', () => {
  it('splits single-line Sources: [1] ... [6] ... with URLs into a label + 6-item ordered list', () => {
    const content =
      'Sources: [1] https://www.python.org/downloads — Download Python | Python.org ' +
      '[2] https://www.python.org/downloads/release/python-3152 — Python Release Python 3.15.2 ' +
      '[3] https://pypi.org/project/pygount — pygount · PyPI ' +
      '[4] https://pygount.readthedocs.io/en/latest/changes/ — Changes - pygount ' +
      '[5] https://www.tiobe.com/tiobe-index/ — TIOBE Index November 2026 ' +
      '[6] https://pypi.org/pypi/pygount/json — PyPI JSON API - pygount';

    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).toContain('>Sources:</p>');
    expect(html).toContain('<ol');
    const items = html.match(/<li[\s>]/g) ?? [];
    expect(items).toHaveLength(6);
    expect(html).toContain('https://www.python.org/downloads');
    expect(html).toContain('https://pypi.org/pypi/pygount/json');
  });

  it('splits bold Chinese 参考来源：** [1] ... [2] ... into label + ordered list', () => {
    const content =
      '**参考来源：** [1] https://example.com/a — 文档 A [2] https://example.com/b — 文档 B';

    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).toContain('参考来源：');
    expect(html).toContain('<ol');
    expect((html.match(/<li[\s>]/g) ?? []).length).toBe(2);
  });

  it('splits inline circled-number items after a Chinese colon (精读发现：① ... ② ...)', () => {
    const content =
      '精读发现：① 默认演示流水线统计退化——去重后仅 3 个 token、单批次；② 36% 文档串覆盖被测试文件拉低，模块内函数其实全有 docstring。';

    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).toContain('>精读发现：</p>');
    expect(html).toContain('<ol');
    expect((html.match(/<li[\s>]/g) ?? []).length).toBe(2);
    expect(html).toContain('默认演示流水线统计退化');
    expect(html).toContain('36% 文档串覆盖被测试文件拉低');
  });

  it('splits colon + inline parenthesized numbering into lead-in + ordered list', () => {
    const content =
      '主要改动：(1) 修复历史对话切模跳新对话；(2) 修复内置浏览器外部站点 CSP 拦截；(3) 消除流式卡片闪跳。';

    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).toContain('>主要改动：</p>');
    expect(html).toContain('<ol');
    expect((html.match(/<li[\s>]/g) ?? []).length).toBe(3);
  });

  it('keeps normal body prose with inline [1][2] citations untouched (does NOT turn prose into a list)', () => {
    const content =
      '联网查证：CPython 最新稳定版 3.15.2 (2026-10-25 发布) [1][2]——我从 python.org 原文 grep 到 3.15.2 出现 14 次；pygount 最新 3.2.0 [3]。';

    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).not.toContain('<ol');
    expect(html).toContain('data-citation');
  });

  it('never alters fenced code blocks containing Sources: [1] ... [2] ...', () => {
    const content = '```txt\nSources: [1] https://a.test [2] https://b.test\n```';

    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="zh" />);

    expect(html).not.toContain('<ol');
    expect(html).toContain('Sources: [1] https://a.test [2] https://b.test');
  });

  it('does not split short parenthetical phrases like see: (1) and (2)', () => {
    const content = 'Note: (1) a (2) b';

    const html = renderToStaticMarkup(<MarkdownRenderer content={content} language="en" />);

    expect(html).not.toContain('<ol');
  });
});
