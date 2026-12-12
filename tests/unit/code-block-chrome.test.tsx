import { cleanup, render, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../../src/stores/useAppStore';
import { CodeBlock } from '../../src/modules/chat-shell/components/CodeBlock';

afterEach(cleanup);

describe('fenced code block', () => {
  it('renders a bordered panel with a 32px language and copy header', () => {
    const html = renderToStaticMarkup(
      <CodeBlock code="print(1)" language="python" uiLanguage="zh" />
    );

    expect(html).toContain('data-markdown-copy="code-block"');
    expect(html).toContain('data-markdown-copy-text="print(1)"');
    expect(html).toContain('overflow-hidden rounded-xl border border-border-subtle bg-panel');
    expect(html).toContain('data-markdown-copy="exclude"');
    expect(html).toContain('h-8 items-center border-b border-border-subtle px-3.5');
    expect(html).toContain('>python</span>');
    expect(html).toContain('aria-label="复制代码"');
  });

  it('preserves indentation and full long lines inside a scrollable, left-aligned body', () => {
    const code = `def example():
    return "${'x'.repeat(240)}_end"`;
    const { settings } = useAppStore.getState();
    useAppStore.setState({ settings: { ...settings, showLineNumbers: false } });
    try {
      const { container, unmount } = render(<CodeBlock code={code} uiLanguage="en" />);
      const body = container.querySelector<HTMLElement>('[data-fenced-code-body]')!;
      expect(body.dir).toBe('ltr');
      expect(body.tabIndex).toBe(0);
      expect(body.className).toContain('overflow-x-auto px-4 py-3.5 text-left');
      expect(body.className).toContain('font-mono text-[13.5px] leading-[1.6]');
      expect(body.querySelector('pre code')?.textContent).toBe(code);
      expect(
        container.querySelector('button[aria-label="Copy code"]')?.getAttribute('aria-label')
      ).toBe('Copy code');
      unmount();
    } finally {
      useAppStore.setState({ settings });
    }
  });

  it('keeps Shiki-highlighted Python in the same scrollport', async () => {
    const code = `if True:
    print("${'x'.repeat(160)}_end")`;
    const { container } = render(<CodeBlock code={code} language="python" uiLanguage="en" />);
    await waitFor(() => {
      const highlighted = container.querySelector('[data-fenced-code-body] pre.shiki code');
      expect(highlighted?.textContent).toBe(code);
    });
  });
});
