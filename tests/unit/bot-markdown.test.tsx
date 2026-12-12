import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotStageCanvasContext } from '../../src/modules/bot-shell/components/BotStageCanvasContext';
import { BotMarkdown } from '../../src/modules/bot-shell/components/BotMarkdown';

vi.mock('../../src/shared/ui/MermaidDiagram', () => ({
  MermaidDiagram: ({ chart }: { chart: string }) => <div data-test-mermaid>{chart}</div>,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('BotMarkdown math and code', () => {
  it('renders inline, display, and fenced formulas with KaTeX without code controls', async () => {
    const { container } = render(
      <BotMarkdown text={'Energy $E=mc^2$.\n\n$$\n\\frac{1}{2}x^2\n$$\n\n```math\nx^2\n```'} />
    );

    await waitFor(() => expect(container.querySelectorAll('.katex')).toHaveLength(3));
    expect(container.querySelector('p .katex')).toBeTruthy();
    expect(container.querySelectorAll('.katex-display .katex')).toHaveLength(2);
    expect(container.querySelector('annotation')?.textContent).toBe('E=mc^2');
    expect(screen.queryByRole('button', { name: 'Copy code' })).toBeNull();
  });

  it('renders Chinese price ranges as prose while preserving math', () => {
    const { container } = render(<BotMarkdown text="费用 $20 到 30$，公式 $x^2$。" />);
    expect(container.textContent).toContain('20 到 30');
    expect(container.querySelectorAll('.katex')).toHaveLength(1);
  });

  it('waits for a matching Mermaid closing fence while streaming', async () => {
    const text = '~~~~mermaid\ngraph TD\n  A --> B';
    const { container, rerender } = render(<BotMarkdown text={text} isStreaming />);
    expect(container.querySelector('[data-test-mermaid]')).toBeNull();
    rerender(<BotMarkdown text={text + '\n~~~'} isStreaming />);
    expect(container.querySelector('[data-test-mermaid]')).toBeNull();
    rerender(<BotMarkdown text={text + '\n~~~~'} isStreaming />);
    await waitFor(() =>
      expect(container.querySelector('[data-test-mermaid]')?.textContent).toContain('A --> B')
    );
  });

  it.each([
    ['en', 'Copy code', 'Copied'],
    ['zh', '复制代码', '已复制'],
  ] as const)(
    'copies exact fenced code and shows %s success feedback',
    async (language, label, copied) => {
      const writeText = vi.fn(async () => undefined);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      const code = 'const label = "<tag>";\n\n\n  console.log(label);  ';
      const { container } = render(
        <BotMarkdown text={'```typescript\n' + code + '\n```'} language={language} />
      );

      expect(screen.getByText('typescript')).toBeTruthy();
      expect(
        container
          .querySelector('[data-markdown-copy-text]')
          ?.getAttribute('data-markdown-copy-text')
      ).toBe(code);
      expect(container.querySelector('[data-fenced-code-body] span')?.textContent).toBeTruthy();
      expect(
        screen.getByRole('button', { name: language === 'zh' ? '换行' : 'Wrap' })
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: label }));

      await screen.findByRole('button', { name: copied });
      expect(writeText).toHaveBeenCalledExactlyOnceWith(code);
    }
  );

  it('provides a language fallback and copies an unlabeled fenced path as code', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { container } = render(<BotMarkdown text={'```\n/tmp/report.ts\n```'} language="zh" />);

    expect(screen.getByText('代码')).toBeTruthy();
    expect(
      container.querySelector('[data-markdown-copy-text]')?.getAttribute('data-markdown-copy-text')
    ).toBe('/tmp/report.ts');
    expect(container.querySelector('[data-fenced-code-body]')?.textContent).toContain(
      '/tmp/report.ts'
    );
    expect(container.querySelector('.bot-file-chip')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '复制代码' }));
    await screen.findByRole('button', { name: '已复制' });
    expect(writeText).toHaveBeenCalledExactlyOnceWith('/tmp/report.ts');
  });

  it.each([
    ['en', 'Copy code', 'Could not copy code. Try again.'],
    ['zh', '复制代码', '复制失败，请重试。'],
  ] as const)(
    'handles clipboard rejection in %s and permits retry',
    async (language, label, failed) => {
      const writeText = vi
        .fn()
        .mockRejectedValueOnce(new Error('denied'))
        .mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      render(<BotMarkdown text={'```sh\necho hello\n```'} language={language} />);

      fireEvent.click(screen.getByRole('button', { name: label }));
      expect((await screen.findByRole('alert')).textContent).toBe(failed);
      expect(screen.queryByText(language === 'zh' ? '已复制' : 'Copied')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: label }));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(writeText).toHaveBeenCalledTimes(2);
    }
  );

  it('does not claim success when clipboard access is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    render(<BotMarkdown text={'```text\nhello\n```'} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not copy code. Try again.');
    expect(screen.queryByText('Copied')).toBeNull();
  });

  it('clears copied feedback after a short delay', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => undefined) } });
    render(<BotMarkdown text={'```js\n1 + 1\n```'} />);

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy code' })));
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
    act(() => vi.advanceTimersByTime(2_000));
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy();
  });

  it('opens Windows links and local images through Bot preview without direct local URLs', () => {
    const preview = vi.fn();
    const path = String.raw`C:\中文 目录\报告.md`;
    const { container } = render(
      <BotStageCanvasContext.Provider value={preview}>
        <BotMarkdown
          sessionId="s"
          workspace="D:/other"
          text={`[report](<${path}#L2>) ![chart](D:/图%20表.png) ![file](file:///C:/a.png) ![web](https://example.test/p.png)`}
        />
      </BotStageCanvasContext.Provider>
    );
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(screen.getByRole('img').getAttribute('src')).toBe('https://example.test/p.png');
    for (const [label, target] of [
      ['report', path],
      ['chart', 'D:/图 表.png'],
      ['file', 'C:/a.png'],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(preview).toHaveBeenLastCalledWith({ kind: 'file', path: target, sessionId: 's' });
    }
  });

  it('rejects unsafe and drive-relative protocols in Bot links and images', () => {
    const { container } = render(
      <BotMarkdown text="[bad](javascript:evil.md) [bad](C:relative.md) [bad](x://host/evil.md) ![bad](data:text/html,evil)" />
    );
    expect(container.querySelector('button, a, img')).toBeNull();
  });

  it('keeps inline code and external and local file links interactive', async () => {
    const openExternalUrl = vi.fn(async () => ({ ok: true }));
    const openFilePath = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { openExternalUrl, openFilePath });
    const { container } = render(
      <BotMarkdown
        text={
          'Use `answer` and [docs](https://example.com/docs) or `docs/report.docx`. Keep `report.docx` literal.'
        }
        workspace="/work"
      />
    );

    expect(container.querySelector('code')?.textContent).toBe('answer');
    expect(screen.queryByRole('button', { name: 'Copy code' })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'docs' }));
    await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/docs'));
    fireEvent.click(screen.getByRole('button', { name: 'docs/report.docx' }));
    await waitFor(() =>
      expect(openFilePath).toHaveBeenCalledWith('/work/docs/report.docx', undefined)
    );
  });
});
