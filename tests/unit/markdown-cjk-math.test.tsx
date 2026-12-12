// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';

describe('MarkdownRenderer CJK math guard', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders LLM price markdown as plain text without KaTeX warnings', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'输入 $0.435/M 输出 $0.87/M，上下文 393K'} language="zh" />
    );

    expect(html).not.toContain('katex');
    expect(html).toContain('0.435/M 输出 0.87/M');
    expect(warn).not.toHaveBeenCalled();
  });

  it('renders real single-dollar math when streamed into a message', async () => {
    const view = render(<MarkdownRenderer content="能量" language="zh" isStreaming />);
    view.rerender(<MarkdownRenderer content={'能量 $E=mc^2$ 守恒'} language="zh" isStreaming />);

    expect(view.container.textContent).toContain('守恒');
    await waitFor(() =>
      expect(view.container.querySelector('.katex annotation')?.textContent).toBe('E=mc^2')
    );
  });
});
